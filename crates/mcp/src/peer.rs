#[cfg(unix)]
use std::path::PathBuf;

#[cfg(unix)]
use std::os::unix::net::UnixStream;

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum PeerError {
    #[error("invalid peer identity: {0}")]
    InvalidPeer(String),
    #[error("peer verification is unavailable: {0}")]
    Unavailable(String),
    #[error("peer credentials could not be read: {0}")]
    Credentials(String),
}

#[cfg(unix)]
pub trait PeerVerifier: Send + Sync {
    fn verify(&self, stream: &UnixStream) -> Result<PeerIdentity, PeerError>;
}

#[cfg(unix)]
#[derive(Debug, Clone)]
pub struct SystemPeerVerifier {
    expected_bridge_path: PathBuf,
    expected_bridge_identifier: String,
}

#[cfg(unix)]
impl SystemPeerVerifier {
    pub fn new(
        expected_bridge_path: impl Into<PathBuf>,
        expected_bridge_identifier: impl Into<String>,
    ) -> Self {
        Self {
            expected_bridge_path: expected_bridge_path.into(),
            expected_bridge_identifier: expected_bridge_identifier.into(),
        }
    }

    pub fn expected_bridge_path(&self) -> &std::path::Path {
        &self.expected_bridge_path
    }
}

#[cfg(unix)]
impl PeerVerifier for SystemPeerVerifier {
    fn verify(&self, stream: &UnixStream) -> Result<PeerIdentity, PeerError> {
        let (uid, pid) = unix_peer_credentials(stream)?;
        let current_uid = unsafe { libc::geteuid() };
        if uid != current_uid {
            return Err(PeerError::InvalidPeer(
                "peer is not owned by the current user".into(),
            ));
        }

        let expected_path = std::fs::canonicalize(&self.expected_bridge_path)
            .map_err(|_| PeerError::InvalidPeer("expected bridge executable is not installed".into()))?;
        let peer_path = peer_executable_path(pid)?;
        let canonical_peer_path = std::fs::canonicalize(&peer_path).map_err(|_| {
            PeerError::InvalidPeer("peer executable path could not be resolved".into())
        })?;
        if canonical_peer_path != expected_path {
            return Err(PeerError::InvalidPeer(
                "peer executable does not match the bundled bridge path".into(),
            ));
        }

        #[cfg(target_os = "macos")]
        {
            let verified = macos::verify_signed_peer(
                pid,
                &self.expected_bridge_identifier,
            )?;
            let (parent_name, parent_identifier) = macos::parent_identity(pid);
            Ok(PeerIdentity {
                uid,
                pid: pid as u32,
                bridge_path: canonical_peer_path.to_string_lossy().to_string(),
                bridge_identifier: Some(verified.identifier),
                bridge_requirement: Some(verified.requirement),
                parent_name,
                parent_identifier,
            })
        }

        #[cfg(not(target_os = "macos"))]
        {
            let _ = &canonical_peer_path;
            Err(PeerError::Unavailable(
                "code-signature peer verification is only available on macOS".into(),
            ))
        }
    }
}

#[cfg(target_os = "linux")]
fn unix_peer_credentials(stream: &UnixStream) -> Result<(u32, i32), PeerError> {
    use std::os::unix::io::AsRawFd;
    let mut cred = libc::ucred {
        pid: 0,
        uid: 0,
        gid: 0,
    };
    let mut len = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    let rc = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            &mut cred as *mut libc::ucred as *mut libc::c_void,
            &mut len,
        )
    };
    if rc != 0 {
        return Err(PeerError::Credentials(
            std::io::Error::last_os_error().to_string(),
        ));
    }
    Ok((cred.uid, cred.pid))
}

#[cfg(all(unix, not(target_os = "linux")))]
fn unix_peer_credentials(stream: &UnixStream) -> Result<(u32, i32), PeerError> {
    use std::os::unix::io::AsRawFd;
    #[cfg(target_os = "macos")]
    {
        let mut uid: libc::uid_t = 0;
        let mut gid: libc::gid_t = 0;
        let rc = unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) };
        if rc != 0 {
            return Err(PeerError::Credentials(
                std::io::Error::last_os_error().to_string(),
            ));
        }
        let mut pid: libc::pid_t = 0;
        let mut len = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
        let rc = unsafe {
            libc::getsockopt(
                stream.as_raw_fd(),
                libc::SOL_LOCAL,
                libc::LOCAL_PEERPID,
                &mut pid as *mut libc::pid_t as *mut libc::c_void,
                &mut len,
            )
        };
        if rc != 0 {
            return Err(PeerError::Credentials(
                std::io::Error::last_os_error().to_string(),
            ));
        }
        Ok((uid as u32, pid as i32))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = stream;
        Err(PeerError::Unavailable(
            "peer credential lookup is unavailable on this Unix platform".into(),
        ))
    }
}

#[cfg(unix)]
fn peer_executable_path(pid: i32) -> Result<PathBuf, PeerError> {
    #[cfg(target_os = "macos")]
    {
        let mut buf = vec![0u8; 4096];
        let len = unsafe {
            libc::proc_pidpath(
                pid,
                buf.as_mut_ptr() as *mut libc::c_void,
                buf.len() as u32,
            )
        };
        if len <= 0 {
            return Err(PeerError::Credentials(
                "peer process executable path is unavailable".into(),
            ));
        }
        let raw = &buf[..len as usize];
        let end = raw.iter().position(|b| *b == 0).unwrap_or(raw.len());
        let text = std::str::from_utf8(&raw[..end])
            .map_err(|_| PeerError::Credentials("peer executable path is not UTF-8".into()))?;
        Ok(PathBuf::from(text))
    }
    #[cfg(target_os = "linux")]
    {
        let path = std::fs::read_link(format!("/proc/{pid}/exe"))
            .map_err(|err| PeerError::Credentials(err.to_string()))?;
        if path.to_string_lossy().ends_with(" (deleted)") {
            return Err(PeerError::InvalidPeer(
                "peer executable has been unlinked".into(),
            ));
        }
        Ok(path)
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = pid;
        Err(PeerError::Unavailable(
            "peer executable lookup is unavailable on this platform".into(),
        ))
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use super::PeerError;
    use core_foundation::array::{CFArray, CFArrayGetValueAtIndex};
    use core_foundation::base::TCFType;
    use core_foundation::data::CFData;
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::number::CFNumber;
    use core_foundation::string::{CFString, CFStringRef};
    use std::ffi::c_void;
    use std::ptr;

    type SecCodeRef = *const c_void;
    type SecStaticCodeRef = *const c_void;
    type SecRequirementRef = *const c_void;
    type SecCertificateRef = *const c_void;
    type SecCSFlags = u32;
    type OSStatus = i32;
    type CFTypeRef = *const c_void;

    const SEC_CS_DEFAULT_FLAGS: SecCSFlags = 0;
    const SEC_CS_SIGNING_INFORMATION: SecCSFlags = 1 << 1;

    #[link(name = "Security", kind = "framework")]
    extern "C" {
        static kSecGuestAttributePid: CFStringRef;
        static kSecCodeInfoIdentifier: CFStringRef;
        static kSecCodeInfoCertificates: CFStringRef;
        fn SecCodeCopyGuestWithAttributes(
            host: SecCodeRef,
            attributes: CFDictionaryRef,
            flags: SecCSFlags,
            guest: *mut SecCodeRef,
        ) -> OSStatus;
        fn SecCodeCopySelf(flags: SecCSFlags, code: *mut SecCodeRef) -> OSStatus;
        fn SecCodeCopyStaticCode(
            code: SecCodeRef,
            flags: SecCSFlags,
            static_code: *mut SecStaticCodeRef,
        ) -> OSStatus;
        fn SecCodeCheckValidity(
            code: SecCodeRef,
            flags: SecCSFlags,
            requirement: SecRequirementRef,
        ) -> OSStatus;
        fn SecCodeCopyDesignatedRequirement(
            code: SecStaticCodeRef,
            flags: SecCSFlags,
            requirement: *mut SecRequirementRef,
        ) -> OSStatus;
        fn SecRequirementCopyString(
            requirement: SecRequirementRef,
            flags: SecCSFlags,
            text: *mut CFStringRef,
        ) -> OSStatus;
        fn SecCodeCopySigningInformation(
            code: SecStaticCodeRef,
            flags: SecCSFlags,
            information: *mut CFDictionaryRef,
        ) -> OSStatus;
        fn SecCertificateCopyData(certificate: SecCertificateRef) -> *const c_void;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(value: CFTypeRef);
    }

    struct OwnedCf(CFTypeRef);

    impl Drop for OwnedCf {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe { CFRelease(self.0) };
            }
        }
    }

    pub(super) struct VerifiedCode {
        pub identifier: String,
        pub requirement: String,
    }

    unsafe fn code_for_pid(pid: i32) -> Result<OwnedCf, PeerError> {
        let key = CFString::wrap_under_get_rule(kSecGuestAttributePid);
        let value = CFNumber::from(i64::from(pid));
        let attrs = CFDictionary::from_CFType_pairs(&[(key, value)]);
        let mut code: SecCodeRef = ptr::null();
        let status = SecCodeCopyGuestWithAttributes(
            ptr::null(),
            attrs.as_concrete_TypeRef(),
            SEC_CS_DEFAULT_FLAGS,
            &mut code,
        );
        if status != 0 || code.is_null() {
            return Err(PeerError::InvalidPeer(format!(
                "peer process code signature is unavailable ({status})"
            )));
        }
        Ok(OwnedCf(code))
    }

    unsafe fn signing_identifier(code: SecCodeRef) -> Option<String> {
        let mut info: CFDictionaryRef = ptr::null();
        if SecCodeCopySigningInformation(
            code,
            SEC_CS_DEFAULT_FLAGS,
            &mut info,
        ) != 0
            || info.is_null()
        {
            return None;
        }
        let info = CFDictionary::<CFString, core_foundation::base::CFType>::wrap_under_create_rule(
            info,
        );
        let key = CFString::wrap_under_get_rule(kSecCodeInfoIdentifier);
        info.find(&key)
            .and_then(|value| value.downcast::<CFString>())
            .map(|value| value.to_string())
    }

    unsafe fn leaf_certificate(code: SecCodeRef) -> Option<Vec<u8>> {
        let mut info: CFDictionaryRef = ptr::null();
        if SecCodeCopySigningInformation(
            code,
            SEC_CS_SIGNING_INFORMATION,
            &mut info,
        ) != 0
            || info.is_null()
        {
            return None;
        }
        let info = CFDictionary::<CFString, core_foundation::base::CFType>::wrap_under_create_rule(
            info,
        );
        let cert_key = CFString::wrap_under_get_rule(kSecCodeInfoCertificates);
        let certs = info.find(&cert_key)?.downcast::<CFArray>()?;
        if certs.is_empty() {
            return None;
        }
        let cert_ptr =
            CFArrayGetValueAtIndex(certs.as_concrete_TypeRef(), 0) as SecCertificateRef;
        if cert_ptr.is_null() {
            return None;
        }
        let data_ptr = SecCertificateCopyData(cert_ptr);
        if data_ptr.is_null() {
            return None;
        }
        let data = CFData::wrap_under_create_rule(data_ptr as _);
        Some(data.bytes().to_vec())
    }

    unsafe fn designated_requirement(code: SecCodeRef) -> Option<String> {
        let mut static_code: SecStaticCodeRef = ptr::null();
        if SecCodeCopyStaticCode(code, SEC_CS_DEFAULT_FLAGS, &mut static_code) != 0
            || static_code.is_null()
        {
            return None;
        }
        let static_guard = OwnedCf(static_code);
        let mut req: SecRequirementRef = ptr::null();
        if SecCodeCopyDesignatedRequirement(
            static_guard.0,
            SEC_CS_DEFAULT_FLAGS,
            &mut req,
        ) != 0
            || req.is_null()
        {
            return None;
        }
        let req_guard = OwnedCf(req);
        let mut text: CFStringRef = ptr::null();
        if SecRequirementCopyString(req_guard.0, SEC_CS_DEFAULT_FLAGS, &mut text) != 0
            || text.is_null()
        {
            return None;
        }
        let text = CFString::wrap_under_create_rule(text);
        Some(text.to_string())
    }

    pub(super) fn verify_signed_peer(
        pid: i32,
        expected_identifier: &str,
    ) -> Result<VerifiedCode, PeerError> {
        unsafe {
            let peer_code = code_for_pid(pid)?;
            let status = SecCodeCheckValidity(peer_code.0, SEC_CS_DEFAULT_FLAGS, ptr::null());
            if status != 0 {
                return Err(PeerError::InvalidPeer(format!(
                    "peer code signature is not valid ({status})"
                )));
            }
            let identifier = signing_identifier(peer_code.0).ok_or_else(|| {
                PeerError::InvalidPeer("peer process is not signed with an identifier".into())
            })?;
            if identifier != expected_identifier {
                return Err(PeerError::InvalidPeer(
                    "peer is not the expected signed bridge".into(),
                ));
            }
            let requirement = designated_requirement(peer_code.0).ok_or_else(|| {
                PeerError::InvalidPeer("peer code requirement is unavailable".into())
            })?;
            if requirement.trim().is_empty() {
                return Err(PeerError::InvalidPeer(
                    "peer code requirement is empty".into(),
                ));
            }
            let peer_cert = leaf_certificate(peer_code.0).ok_or_else(|| {
                PeerError::InvalidPeer("peer is not signed with a signing certificate".into())
            })?;

            let mut self_code: SecCodeRef = ptr::null();
            let status = SecCodeCopySelf(SEC_CS_DEFAULT_FLAGS, &mut self_code);
            if status != 0 || self_code.is_null() {
                return Err(PeerError::Unavailable(format!(
                    "LazyScreenRecorder signing identity is unavailable ({status})"
                )));
            }
            let self_guard = OwnedCf(self_code);
            let self_cert = leaf_certificate(self_guard.0).ok_or_else(|| {
                PeerError::Unavailable(
                    "LazyScreenRecorder is not signed with a verifiable identity".into(),
                )
            })?;
            if peer_cert != self_cert {
                return Err(PeerError::InvalidPeer(
                    "peer signing certificate does not match LazyScreenRecorder".into(),
                ));
            }
            Ok(VerifiedCode {
                identifier,
                requirement,
            })
        }
    }

    pub(super) fn parent_identity(pid: i32) -> (Option<String>, Option<String>) {
        unsafe {
            let mut info = std::mem::zeroed::<libc::proc_bsdinfo>();
            let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
            let rc = libc::proc_pidinfo(
                pid,
                libc::PROC_PIDTBSDINFO,
                0,
                &mut info as *mut libc::proc_bsdinfo as *mut c_void,
                size,
            );
            if rc <= 0 || info.pbi_ppid == 0 {
                return (None, None);
            }
            let ppid = info.pbi_ppid as i32;
            let path = super::peer_executable_path(ppid).ok();
            let parent_name = path
                .as_ref()
                .and_then(|p| p.file_name())
                .map(|n| n.to_string_lossy().to_string());
            let parent_identifier = code_for_pid(ppid)
                .ok()
                .and_then(|code| signing_identifier(code.0))
                .or_else(|| parent_name.clone());
            (parent_name, parent_identifier)
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PeerIdentity {
    pub uid: u32,
    pub pid: u32,
    pub bridge_path: String,
    pub bridge_identifier: Option<String>,
    pub bridge_requirement: Option<String>,
    pub parent_name: Option<String>,
    pub parent_identifier: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ApprovedClient {
    pub bridge_path: String,
    pub bridge_identifier: String,
    pub bridge_requirement: String,
    pub parent_name: Option<String>,
    pub parent_identifier: Option<String>,
    pub approved_at: u64,
}

fn normalized_optional(value: &Option<String>) -> Option<&str> {
    value.as_deref().map(str::trim).filter(|v| !v.is_empty())
}

impl ApprovedClient {
    pub fn from_peer(peer: &PeerIdentity, approved_at: u64) -> Result<Self, PeerError> {
        let bridge_path = peer.bridge_path.trim();
        if bridge_path.is_empty() {
            return Err(PeerError::InvalidPeer("bridge path is empty".into()));
        }
        let bridge_identifier = normalized_optional(&peer.bridge_identifier)
            .ok_or_else(|| PeerError::InvalidPeer("bridge code identifier is missing".into()))?
            .to_string();
        let bridge_requirement = normalized_optional(&peer.bridge_requirement)
            .ok_or_else(|| PeerError::InvalidPeer("bridge signing requirement is missing".into()))?
            .to_string();
        Ok(Self {
            bridge_path: bridge_path.to_string(),
            bridge_identifier,
            bridge_requirement,
            parent_name: normalized_optional(&peer.parent_name).map(str::to_string),
            parent_identifier: normalized_optional(&peer.parent_identifier).map(str::to_string),
            approved_at,
        })
    }

    pub fn matches_peer(&self, peer: &PeerIdentity) -> bool {
        if self.bridge_path.is_empty() || self.bridge_identifier.is_empty() || self.bridge_requirement.is_empty() {
            return false;
        }
        self.bridge_path == peer.bridge_path.trim()
            && peer
                .bridge_identifier
                .as_deref()
                .map(str::trim)
                == Some(self.bridge_identifier.as_str())
            && peer
                .bridge_requirement
                .as_deref()
                .map(str::trim)
                == Some(self.bridge_requirement.as_str())
            && normalized_optional(&peer.parent_name) == self.parent_name.as_deref()
            && normalized_optional(&peer.parent_identifier) == self.parent_identifier.as_deref()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PeerAuthDecision {
    Approved,
    FirstUseApprovalRequired,
    Mismatch,
}

pub fn evaluate_peer(
    approved: Option<&ApprovedClient>,
    peer: &PeerIdentity,
    current_uid: u32,
) -> PeerAuthDecision {
    if peer.uid != current_uid {
        return PeerAuthDecision::Mismatch;
    }
    match approved {
        None => PeerAuthDecision::FirstUseApprovalRequired,
        Some(binding) if binding.matches_peer(peer) => PeerAuthDecision::Approved,
        Some(_) => PeerAuthDecision::Mismatch,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn peer() -> PeerIdentity {
        PeerIdentity {
            uid: 501,
            pid: 1234,
            bridge_path: "/Applications/LazyScreenRecorder.app/Contents/MacOS/lsr-mcp".into(),
            bridge_identifier: Some("lsr-mcp".into()),
            bridge_requirement: Some("identifier \"lsr-mcp\" and certificate leaf = H\"abc\"".into()),
            parent_name: Some("OpenCode".into()),
            parent_identifier: Some("ai.opencode.desktop".into()),
        }
    }

    #[test]
    fn approval_binding_matches_identity_fields() {
        let p = peer();
        let approved = ApprovedClient::from_peer(&p, 100).unwrap();
        assert!(approved.matches_peer(&p));

        let mut wrong_path = p.clone();
        wrong_path.bridge_path = "/tmp/lsr-mcp".into();
        assert!(!approved.matches_peer(&wrong_path));

        let mut wrong_identifier = p.clone();
        wrong_identifier.bridge_identifier = Some("evil".into());
        assert!(!approved.matches_peer(&wrong_identifier));

        let mut missing_requirement = p.clone();
        missing_requirement.bridge_requirement = None;
        assert!(!approved.matches_peer(&missing_requirement));

        let mut wrong_parent = p.clone();
        wrong_parent.parent_name = Some("OtherApp".into());
        assert!(!approved.matches_peer(&wrong_parent));

        let mut missing_parent = p.clone();
        missing_parent.parent_identifier = None;
        assert!(!approved.matches_peer(&missing_parent));
    }

    #[test]
    fn approval_requires_bridge_identity() {
        let mut p = peer();
        p.bridge_path = "  ".into();
        assert!(ApprovedClient::from_peer(&p, 100).is_err());

        let mut p = peer();
        p.bridge_identifier = None;
        assert!(ApprovedClient::from_peer(&p, 100).is_err());

        let mut p = peer();
        p.bridge_requirement = Some(" ".into());
        assert!(ApprovedClient::from_peer(&p, 100).is_err());
    }

    #[test]
    fn peer_evaluation_requires_same_user_and_binding() {
        let p = peer();
        assert_eq!(
            evaluate_peer(None, &p, 501),
            PeerAuthDecision::FirstUseApprovalRequired
        );
        assert_eq!(
            evaluate_peer(None, &p, 502),
            PeerAuthDecision::Mismatch
        );
        let approved = ApprovedClient::from_peer(&p, 100).unwrap();
        assert_eq!(
            evaluate_peer(Some(&approved), &p, 501),
            PeerAuthDecision::Approved
        );
        let mut other = p.clone();
        other.pid = 9999;
        assert_eq!(
            evaluate_peer(Some(&approved), &other, 501),
            PeerAuthDecision::Approved
        );
        other.bridge_requirement = Some("other".into());
        assert_eq!(
            evaluate_peer(Some(&approved), &other, 501),
            PeerAuthDecision::Mismatch
        );
    }
}
