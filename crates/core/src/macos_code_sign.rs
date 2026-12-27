use core_foundation::array::{CFArray, CFArrayGetValueAtIndex};
use core_foundation::base::{CFType, TCFType};
use core_foundation::data::CFData;
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::string::{CFString, CFStringRef};
use core_foundation::url::CFURL;
use std::ffi::c_void;
use std::path::Path;
use std::ptr;

type SecStaticCodeRef = *const c_void;
type SecCodeRef = *const c_void;
type SecCertificateRef = *const c_void;
type CFTypeRef = *const c_void;
type OSStatus = i32;
type SecCSFlags = u32;

const SEC_CS_DEFAULT_FLAGS: SecCSFlags = 0;
const SEC_CS_SIGNING_INFORMATION: SecCSFlags = 1 << 1;

#[link(name = "Security", kind = "framework")]
extern "C" {
    static kSecCodeInfoIdentifier: CFStringRef;
    static kSecCodeInfoCertificates: CFStringRef;
    static kSecCodeInfoTeamIdentifier: CFStringRef;
    fn SecStaticCodeCreateWithPath(
        path: *const c_void,
        flags: SecCSFlags,
        static_code: *mut SecStaticCodeRef,
    ) -> OSStatus;
    fn SecStaticCodeCheckValidity(
        static_code: SecStaticCodeRef,
        flags: SecCSFlags,
        requirement: *const c_void,
    ) -> OSStatus;
    fn SecCodeCopySelf(flags: SecCSFlags, code: *mut SecCodeRef) -> OSStatus;
    fn SecCodeCopyStaticCode(
        code: SecCodeRef,
        flags: SecCSFlags,
        static_code: *mut SecStaticCodeRef,
    ) -> OSStatus;
    fn SecCodeCopySigningInformation(
        code: SecStaticCodeRef,
        flags: SecCSFlags,
        information: *mut CFDictionaryRef,
    ) -> OSStatus;
    fn SecCertificateCopyData(certificate: SecCertificateRef) -> CFTypeRef;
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

unsafe fn signing_info(
    code: SecStaticCodeRef,
) -> Option<CFDictionary<CFString, CFType>> {
    let mut info: CFDictionaryRef = ptr::null();
    if SecCodeCopySigningInformation(code, SEC_CS_SIGNING_INFORMATION, &mut info) != 0
        || info.is_null()
    {
        return None;
    }
    Some(CFDictionary::wrap_under_create_rule(info))
}

unsafe fn string_value(
    info: &CFDictionary<CFString, CFType>,
    key: CFStringRef,
) -> Option<String> {
    let key = CFString::wrap_under_get_rule(key);
    info.find(&key)
        .and_then(|value| value.downcast::<CFString>())
        .map(|value| value.to_string())
}

unsafe fn leaf_certificate(info: &CFDictionary<CFString, CFType>) -> Option<Vec<u8>> {
    let key = CFString::wrap_under_get_rule(kSecCodeInfoCertificates);
    let certificates = info.find(&key)?.downcast::<CFArray>()?;
    if certificates.is_empty() {
        return None;
    }
    let certificate_ptr =
        CFArrayGetValueAtIndex(certificates.as_concrete_TypeRef(), 0) as SecCertificateRef;
    if certificate_ptr.is_null() {
        return None;
    }
    let data_ptr = SecCertificateCopyData(certificate_ptr);
    if data_ptr.is_null() {
        return None;
    }
    let data = CFData::wrap_under_create_rule(data_ptr as _);
    Some(data.bytes().to_vec())
}

unsafe fn self_signing_info() -> Result<CFDictionary<CFString, CFType>, String> {
    let mut code: SecCodeRef = ptr::null();
    let status = SecCodeCopySelf(SEC_CS_DEFAULT_FLAGS, &mut code);
    if status != 0 || code.is_null() {
        return Err(format!(
            "LazyScreenRecorder signing identity is unavailable ({status})"
        ));
    }
    let code_guard = OwnedCf(code);
    let mut static_code: SecStaticCodeRef = ptr::null();
    let status = SecCodeCopyStaticCode(code_guard.0, SEC_CS_DEFAULT_FLAGS, &mut static_code);
    if status != 0 || static_code.is_null() {
        return Err(format!(
            "LazyScreenRecorder static signature is unavailable ({status})"
        ));
    }
    let static_guard = OwnedCf(static_code);
    signing_info(static_guard.0)
        .ok_or_else(|| "LazyScreenRecorder signing information is unavailable".to_string())
}

pub fn verify_bundled_executable(
    path: &Path,
    expected_identifier: &str,
) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(path)
        .map_err(|_| "the bundled executable is missing".to_string())?;
    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        return Err("the bundled executable must be a regular file".to_string());
    }
    let url = CFURL::from_path(path, false)
        .ok_or_else(|| "the bundled executable path is invalid".to_string())?;
    unsafe {
        let mut static_code: SecStaticCodeRef = ptr::null();
        let status = SecStaticCodeCreateWithPath(
            url.as_concrete_TypeRef() as *const c_void,
            SEC_CS_DEFAULT_FLAGS,
            &mut static_code,
        );
        if status != 0 || static_code.is_null() {
            return Err(format!("code signature could not be read ({status})"));
        }
        let static_guard = OwnedCf(static_code);
        let status = SecStaticCodeCheckValidity(
            static_guard.0,
            SEC_CS_DEFAULT_FLAGS,
            ptr::null(),
        );
        if status != 0 {
            return Err(format!("code signature is not valid ({status})"));
        }
        let helper_info = signing_info(static_guard.0)
            .ok_or_else(|| "code signing information is unavailable".to_string())?;
        let identifier = string_value(&helper_info, kSecCodeInfoIdentifier)
            .ok_or_else(|| "code signing identifier is missing".to_string())?;
        if identifier != expected_identifier {
            return Err(format!(
                "unexpected code signing identifier '{identifier}'"
            ));
        }
        let helper_certificate = leaf_certificate(&helper_info);
        let self_info = self_signing_info()?;
        let self_certificate = leaf_certificate(&self_info);
        match (helper_certificate, self_certificate) {
            (Some(helper), Some(current)) => {
                if helper != current {
                    return Err(
                        "code signing certificate does not match LazyScreenRecorder".to_string(),
                    );
                }
            }
            (None, None) => {}
            (Some(_), None) => {
                return Err(
                    "helper is certificate-signed but LazyScreenRecorder is ad-hoc signed"
                        .to_string(),
                );
            }
            (None, Some(_)) => {
                return Err("helper is not signed with a signing certificate".to_string());
            }
        }
        if let (Some(helper_team), Some(current_team)) = (
            string_value(&helper_info, kSecCodeInfoTeamIdentifier),
            string_value(&self_info, kSecCodeInfoTeamIdentifier),
        ) {
            if helper_team != current_team {
                return Err("code signing team does not match LazyScreenRecorder".to_string());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_unsigned_executable_is_rejected() {
        let missing = std::env::temp_dir().join("lsr_missing_bundled_helper_test");
        let _ = std::fs::remove_file(&missing);
        assert!(verify_bundled_executable(&missing, "lsr-test-helper").is_err());

        let temp = std::env::temp_dir().join(format!(
            "lsr_unsigned_helper_test_{}",
            std::process::id()
        ));
        std::fs::write(&temp, b"not a signed executable").unwrap();
        assert!(verify_bundled_executable(&temp, "lsr-test-helper").is_err());
        let _ = std::fs::remove_file(&temp);
    }
}
