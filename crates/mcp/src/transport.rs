#[cfg(unix)]
pub(crate) use std::os::unix::net::UnixListener as LocalListener;
#[cfg(unix)]
pub use std::os::unix::net::UnixStream as LocalStream;

#[cfg(unix)]
pub(crate) fn bind_listener(socket_path: &std::path::Path) -> std::io::Result<LocalListener> {
    LocalListener::bind(socket_path)
}

#[cfg(unix)]
pub(crate) fn connect_stream(socket_path: &std::path::Path) -> std::io::Result<LocalStream> {
    LocalStream::connect(socket_path)
}

#[cfg(unix)]
pub(crate) fn shutdown_stream(stream: &LocalStream) -> std::io::Result<()> {
    stream.shutdown(std::net::Shutdown::Both)
}

#[cfg(unix)]
pub(crate) fn remove_listener_endpoint(socket_path: &std::path::Path) -> std::io::Result<()> {
    use std::os::unix::fs::FileTypeExt;
    match std::fs::symlink_metadata(socket_path) {
        Ok(meta) if meta.file_type().is_socket() => std::fs::remove_file(socket_path),
        Ok(_) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

#[cfg(unix)]
pub(crate) fn cleanup_stale_endpoint(socket_path: &std::path::Path) -> std::io::Result<bool> {
    use std::os::unix::fs::FileTypeExt;
    match std::fs::symlink_metadata(socket_path) {
        Ok(meta) => {
            if !meta.file_type().is_socket() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "existing path is not a local socket",
                ));
            }
            match LocalStream::connect(socket_path) {
                Ok(_) => Ok(false),
                Err(_) => {
                    std::fs::remove_file(socket_path)?;
                    Ok(true)
                }
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err),
    }
}

#[cfg(unix)]
pub(crate) fn endpoint_display(socket_path: &std::path::Path) -> String {
    socket_path.display().to_string()
}

#[cfg(unix)]
pub(crate) fn verify_private_path_owner(path: &std::path::Path) -> std::io::Result<()> {
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::symlink_metadata(path)?;
    let current = unsafe { libc::geteuid() };
    if meta.uid() != current {
        return Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "path is not owned by the current user",
        ));
    }
    Ok(())
}

#[cfg(windows)]
mod windows_impl {
    use std::ffi::OsStr;
    use std::io::{self, Read, Write};
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{
        CloseHandle, DuplicateHandle, LocalFree, ERROR_BROKEN_PIPE, ERROR_NO_DATA,
        ERROR_PIPE_CONNECTED, ERROR_PIPE_LISTENING, GENERIC_READ, GENERIC_WRITE, HANDLE, HLOCAL,
    };
    use windows::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
        SDDL_REVISION_1,
    };
    use windows::Win32::Security::{
        GetTokenInformation, TokenOwner, TokenUser, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES,
        TOKEN_INFORMATION_CLASS, TOKEN_OWNER, TOKEN_QUERY, TOKEN_USER,
    };
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FlushFileBuffers, ReadFile, WriteFile, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_NONE,
        OPEN_EXISTING, PIPE_ACCESS_DUPLEX,
    };
    use windows::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, GetNamedPipeClientProcessId,
        PeekNamedPipe, SetNamedPipeHandleState, NAMED_PIPE_MODE, PIPE_READMODE_BYTE,
        PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    pub(crate) struct LocalListener {
        pipe_name: String,
        sddl: String,
        current: Mutex<Option<HANDLE>>,
        nonblocking: std::sync::atomic::AtomicBool,
    }

    unsafe impl Send for LocalListener {}
    unsafe impl Sync for LocalListener {}

    pub struct LocalStream {
        handle: HANDLE,
        client_pid: Option<u32>,
        timeouts: Mutex<Timeouts>,
    }

    unsafe impl Send for LocalStream {}
    unsafe impl Sync for LocalStream {}

    #[derive(Clone, Copy)]
    struct Timeouts {
        read: Option<Duration>,
        write: Option<Duration>,
    }

    fn win32_code(code: windows::core::HRESULT) -> u32 {
        (code.0 as u32) & 0xFFFF
    }

    fn io_error(err: windows::core::Error) -> io::Error {
        io::Error::from_raw_os_error(win32_code(err.code()) as i32)
    }

    fn wide(value: &str) -> Vec<u16> {
        OsStr::new(value).encode_wide().chain(Some(0)).collect()
    }

    fn token_sid_string(class: TOKEN_INFORMATION_CLASS) -> io::Result<String> {
        unsafe {
            let mut token = HANDLE::default();
            OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).map_err(io_error)?;
            let mut needed = 0u32;
            let _ = GetTokenInformation(token, class, None, 0, &mut needed);
            if needed == 0 {
                let _ = CloseHandle(token);
                return Err(io::Error::new(
                    io::ErrorKind::Other,
                    "could not query token SID",
                ));
            }
            let mut buffer = vec![0u8; needed as usize];
            let result = GetTokenInformation(
                token,
                class,
                Some(buffer.as_mut_ptr() as *mut core::ffi::c_void),
                needed,
                &mut needed,
            );
            let _ = CloseHandle(token);
            result.map_err(io_error)?;
            let sid = if class == TokenUser {
                (*(buffer.as_ptr() as *const TOKEN_USER)).User.Sid
            } else {
                (*(buffer.as_ptr() as *const TOKEN_OWNER)).Owner
            };
            let mut sid_string = PWSTR::null();
            ConvertSidToStringSidW(sid, &mut sid_string).map_err(io_error)?;
            let text = sid_string
                .to_string()
                .map_err(|_| io::Error::new(io::ErrorKind::Other, "could not format token SID"))?;
            let _ = LocalFree(Some(HLOCAL(sid_string.0 as *mut core::ffi::c_void)));
            Ok(text)
        }
    }

    pub(crate) fn current_user_sid_string() -> io::Result<String> {
        token_sid_string(TokenUser)
    }

    fn current_owner_sid_string() -> io::Result<String> {
        token_sid_string(TokenOwner)
    }

    pub(crate) fn current_user_id() -> u32 {
        let mut hash: u32 = 0x811c_9dc5;
        if let Ok(sid) = current_user_sid_string() {
            for byte in sid.bytes() {
                hash ^= u32::from(byte);
                hash = hash.wrapping_mul(0x0100_0193);
            }
        }
        hash
    }

    fn pipe_name_for_path(path: &Path) -> String {
        let text = path.to_string_lossy();
        if text.starts_with(r"\\.\pipe\") {
            return text.to_string();
        }
        let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
        for byte in text.as_bytes() {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0100_0000_01b3);
        }
        format!(r"\\.\pipe\LazyScreenRecorder-mcp-{hash:016x}")
    }

    pub(crate) fn endpoint_display(socket_path: &Path) -> String {
        pipe_name_for_path(socket_path)
    }

    fn listener_sddl() -> io::Result<String> {
        let sid = current_user_sid_string()?;
        Ok(format!("D:P(A;;GA;;;{sid})(A;;GA;;;SY)"))
    }

    fn create_pipe_instance(pipe_name: &str, sddl: &str) -> io::Result<HANDLE> {
        let sddl_wide = wide(sddl);
        let mut descriptor = PSECURITY_DESCRIPTOR::default();
        unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                PCWSTR(sddl_wide.as_ptr()),
                SDDL_REVISION_1,
                &mut descriptor,
                None,
            )
            .map_err(io_error)?;
            let attributes = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: descriptor.0,
                bInheritHandle: false.into(),
            };
            let name_wide = wide(pipe_name);
            let handle = CreateNamedPipeW(
                PCWSTR(name_wide.as_ptr()),
                PIPE_ACCESS_DUPLEX,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | NAMED_PIPE_MODE(1),
                PIPE_UNLIMITED_INSTANCES,
                1024 * 1024,
                1024 * 1024,
                0,
                Some(&attributes),
            );
            let error = handle.is_invalid().then(io::Error::last_os_error);
            let _ = LocalFree(Some(HLOCAL(descriptor.0)));
            if let Some(error) = error {
                return Err(error);
            }
            Ok(handle)
        }
    }

    impl LocalListener {
        pub(crate) fn new(path: &Path) -> io::Result<Self> {
            let pipe_name = pipe_name_for_path(path);
            let sddl = listener_sddl()?;
            let handle = create_pipe_instance(&pipe_name, &sddl)?;
            Ok(Self {
                pipe_name,
                sddl,
                current: Mutex::new(Some(handle)),
                nonblocking: std::sync::atomic::AtomicBool::new(false),
            })
        }

        pub(crate) fn set_nonblocking(&self, nonblocking: bool) -> io::Result<()> {
            self.nonblocking
                .store(nonblocking, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        }

        pub(crate) fn accept(&self) -> io::Result<(LocalStream, ())> {
            let handle = {
                let mut guard = self
                    .current
                    .lock()
                    .map_err(|_| io::Error::new(io::ErrorKind::Other, "listener lock failed"))?;
                guard.take().ok_or_else(|| {
                    io::Error::new(
                        io::ErrorKind::WouldBlock,
                        "listener has no pending instance",
                    )
                })?
            };
            let connected = match unsafe { ConnectNamedPipe(handle, None) } {
                Ok(()) => true,
                Err(err) => {
                    let code = win32_code(err.code());
                    if code == ERROR_PIPE_CONNECTED.0 || code == ERROR_PIPE_CONNECTED.0 {
                        true
                    } else if code == ERROR_PIPE_LISTENING.0 || code == ERROR_NO_DATA.0 {
                        false
                    } else {
                        let _ = unsafe { CloseHandle(handle) };
                        return Err(io_error(err));
                    }
                }
            };
            if !connected {
                if let Ok(mut guard) = self.current.lock() {
                    *guard = Some(handle);
                }
                let _ = self.nonblocking.load(std::sync::atomic::Ordering::SeqCst);
                return Err(io::Error::new(
                    io::ErrorKind::WouldBlock,
                    "no pending client connection",
                ));
            }
            let mode = PIPE_READMODE_BYTE;
            let _ = unsafe { SetNamedPipeHandleState(handle, Some(&mode), None, None) };
            let mut client_pid = 0u32;
            let _ = unsafe { GetNamedPipeClientProcessId(handle, &mut client_pid) };
            let next = create_pipe_instance(&self.pipe_name, &self.sddl)?;
            if let Ok(mut guard) = self.current.lock() {
                *guard = Some(next);
            }
            Ok((
                LocalStream {
                    handle,
                    client_pid: (client_pid != 0).then_some(client_pid),
                    timeouts: Mutex::new(Timeouts {
                        read: None,
                        write: None,
                    }),
                },
                (),
            ))
        }
    }

    impl Drop for LocalListener {
        fn drop(&mut self) {
            if let Ok(mut guard) = self.current.lock() {
                if let Some(handle) = guard.take() {
                    let _ = unsafe { CloseHandle(handle) };
                }
            }
        }
    }

    impl LocalStream {
        pub(crate) fn client_pid(&self) -> Option<u32> {
            self.client_pid
        }

        pub(crate) fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
            if let Ok(mut guard) = self.timeouts.lock() {
                guard.read = timeout;
            }
            Ok(())
        }

        pub(crate) fn set_write_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
            if let Ok(mut guard) = self.timeouts.lock() {
                guard.write = timeout;
            }
            Ok(())
        }

        pub(crate) fn set_nonblocking(&self, _nonblocking: bool) -> io::Result<()> {
            Ok(())
        }

        pub(crate) fn shutdown(&self) -> io::Result<()> {
            let _ = unsafe { DisconnectNamedPipe(self.handle) };
            Ok(())
        }

        pub(crate) fn try_clone(&self) -> io::Result<Self> {
            let mut duplicated = HANDLE::default();
            unsafe {
                DuplicateHandle(
                    GetCurrentProcess(),
                    self.handle,
                    GetCurrentProcess(),
                    &mut duplicated,
                    0,
                    false,
                    windows::Win32::Foundation::DUPLICATE_SAME_ACCESS,
                )
            }
            .map_err(io_error)?;
            let timeouts = self
                .timeouts
                .lock()
                .map(|guard| *guard)
                .unwrap_or(Timeouts {
                    read: None,
                    write: None,
                });
            Ok(Self {
                handle: duplicated,
                client_pid: self.client_pid,
                timeouts: Mutex::new(timeouts),
            })
        }
    }

    impl Drop for LocalStream {
        fn drop(&mut self) {
            let _ = unsafe { CloseHandle(self.handle) };
        }
    }

    impl Read for LocalStream {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if buf.is_empty() {
                return Ok(0);
            }
            let timeout = self.timeouts.lock().ok().and_then(|guard| guard.read);
            let started = Instant::now();
            loop {
                let mut available = 0u32;
                if let Err(err) =
                    unsafe { PeekNamedPipe(self.handle, None, 0, None, Some(&mut available), None) }
                {
                    let code = win32_code(err.code());
                    if code == ERROR_BROKEN_PIPE.0 || code == 233 {
                        return Ok(0);
                    }
                    return Err(io_error(err));
                }
                if available > 0 {
                    let to_read = buf.len().min(available as usize);
                    let mut bytes_read = 0u32;
                    if let Err(err) = unsafe {
                        ReadFile(
                            self.handle,
                            Some(&mut buf[..to_read]),
                            Some(&mut bytes_read),
                            None,
                        )
                    } {
                        let code = win32_code(err.code());
                        if code == ERROR_BROKEN_PIPE.0 || code == 233 {
                            return Ok(0);
                        }
                        return Err(io_error(err));
                    }
                    return Ok(bytes_read as usize);
                }
                if let Some(limit) = timeout {
                    if started.elapsed() >= limit {
                        return Err(io::Error::new(
                            io::ErrorKind::TimedOut,
                            "named pipe read timed out",
                        ));
                    }
                }
                std::thread::sleep(Duration::from_millis(2));
            }
        }
    }

    impl Write for LocalStream {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            if buf.is_empty() {
                return Ok(0);
            }
            let mut written = 0u32;
            unsafe { WriteFile(self.handle, Some(buf), Some(&mut written), None) }
                .map_err(io_error)?;
            Ok(written as usize)
        }

        fn flush(&mut self) -> io::Result<()> {
            unsafe { FlushFileBuffers(self.handle) }.map_err(io_error)
        }
    }

    pub(crate) fn prepare_listener_path(socket_path: &Path) -> io::Result<()> {
        if let Some(parent) = socket_path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        Ok(())
    }

    pub(crate) fn bind_listener(socket_path: &Path) -> io::Result<LocalListener> {
        LocalListener::new(socket_path)
    }

    pub(crate) fn connect_stream(socket_path: &Path) -> io::Result<LocalStream> {
        let pipe_name = pipe_name_for_path(socket_path);
        let name_wide = wide(&pipe_name);
        let handle = unsafe {
            CreateFileW(
                PCWSTR(name_wide.as_ptr()),
                GENERIC_READ.0 | GENERIC_WRITE.0,
                FILE_SHARE_NONE,
                None,
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                None,
            )
        }
        .map_err(io_error)?;
        let mode = PIPE_READMODE_BYTE;
        let _ = unsafe { SetNamedPipeHandleState(handle, Some(&mode), None, None) };
        Ok(LocalStream {
            handle,
            client_pid: None,
            timeouts: Mutex::new(Timeouts {
                read: None,
                write: None,
            }),
        })
    }

    pub(crate) fn shutdown_stream(stream: &LocalStream) -> io::Result<()> {
        stream.shutdown()
    }

    pub(crate) fn remove_listener_endpoint(_socket_path: &Path) -> io::Result<()> {
        Ok(())
    }

    pub(crate) fn verify_private_path_owner(path: &Path) -> io::Result<()> {
        use windows::Win32::Security::Authorization::{GetNamedSecurityInfoW, SE_FILE_OBJECT};
        use windows::Win32::Security::{
            GetSecurityDescriptorOwner, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
        };
        let wide_path = wide(&path.to_string_lossy());
        unsafe {
            let mut owner = PSID::default();
            let mut descriptor = PSECURITY_DESCRIPTOR::default();
            let status = GetNamedSecurityInfoW(
                PCWSTR(wide_path.as_ptr()),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION,
                Some(&mut owner),
                None,
                None,
                None,
                &mut descriptor,
            );
            if status.0 != 0 {
                return Err(io::Error::from_raw_os_error(status.0 as i32));
            }
            let mut owner_from_descriptor = PSID::default();
            let mut defaulted = windows::core::BOOL::default();
            let result =
                GetSecurityDescriptorOwner(descriptor, &mut owner_from_descriptor, &mut defaulted);
            if result.is_err() {
                let _ = LocalFree(Some(HLOCAL(descriptor.0)));
                return Err(io::Error::new(
                    io::ErrorKind::Other,
                    "could not read file owner",
                ));
            }
            let mut sid_string = PWSTR::null();
            let convert = ConvertSidToStringSidW(owner_from_descriptor, &mut sid_string);
            let owner_string = if convert.is_ok() {
                let text = sid_string.to_string().ok();
                let _ = LocalFree(Some(HLOCAL(sid_string.0 as *mut core::ffi::c_void)));
                text
            } else {
                None
            };
            let _ = LocalFree(Some(HLOCAL(descriptor.0)));
            let current_sid = current_user_sid_string()?;
            let current_owner = current_owner_sid_string().ok();
            let matches_user = owner_string.as_deref() == Some(current_sid.as_str());
            let matches_token_owner = matches!(
                (owner_string.as_deref(), current_owner.as_deref()),
                (Some(owner), Some(token_owner)) if owner == token_owner
            );
            if !matches_user && !matches_token_owner {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "path is not owned by the current user",
                ));
            }
            Ok(())
        }
    }
}

#[cfg(windows)]
pub use windows_impl::LocalStream;
#[cfg(windows)]
pub(crate) use windows_impl::{
    bind_listener, connect_stream, current_user_id, current_user_sid_string, endpoint_display,
    prepare_listener_path, remove_listener_endpoint, shutdown_stream, verify_private_path_owner,
    LocalListener,
};

#[cfg(not(any(unix, windows)))]
compile_error!("LazyScreenRecorder MCP transport supports Unix and Windows targets");
