use std::sync::atomic::{compiler_fence, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

use crate::peer::ApprovedClient;
use crate::protocol::{McpScope, TokenScopes};

pub const TOKEN_PREFIX: &str = "lsrmcp_";
pub const TOKEN_BYTES: usize = 32;
pub const TOKEN_HEX_CHARS: usize = TOKEN_BYTES * 2;
pub const SALT_BYTES: usize = 16;
pub const MAX_LABEL_CHARS: usize = 80;
pub const MIN_TTL_SECONDS: u64 = 60;
pub const MAX_TTL_SECONDS: u64 = 90 * 24 * 60 * 60;
pub const TOKEN_STORE_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Error)]
pub enum TokenError {
    #[error("local MCP is disabled")]
    Disabled,
    #[error("randomness error: {0}")]
    Random(String),
    #[error("invalid token label: {0}")]
    InvalidLabel(String),
    #[error("invalid token scopes: {0}")]
    InvalidScopes(String),
    #[error("invalid token lifetime: {0}")]
    InvalidLifetime(String),
    #[error("invalid peer approval: {0}")]
    InvalidApproval(String),
    #[error("token not found")]
    NotFound,
    #[error("token was rotated or replaced")]
    TokenChanged,
    #[error("invalid token store: {0}")]
    InvalidStore(String),
    #[error("token store permissions are too open")]
    InsecurePermissions,
    #[error("symlink not allowed for token store: {0}")]
    SymlinkNotAllowed(String),
    #[error("failed to resolve data directory")]
    NoDataDir,
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateTokenParams {
    pub label: String,
    #[serde(default)]
    pub scopes: TokenScopes,
    #[serde(default)]
    pub persistent: bool,
    #[serde(default)]
    pub ttl_seconds: Option<u64>,
}

impl CreateTokenParams {
    pub fn normalize(self) -> Result<Self, TokenError> {
        let label = self.label.trim().to_string();
        if label.is_empty() || label.chars().count() > MAX_LABEL_CHARS {
            return Err(TokenError::InvalidLabel(format!(
                "label must be 1..={MAX_LABEL_CHARS} characters"
            )));
        }
        if label.chars().any(|c| c.is_control()) {
            return Err(TokenError::InvalidLabel(
                "label must not contain control characters".into(),
            ));
        }
        if !self.scopes.any() {
            return Err(TokenError::InvalidScopes(
                "at least one scope is required".into(),
            ));
        }
        if let Some(ttl) = self.ttl_seconds {
            if !(MIN_TTL_SECONDS..=MAX_TTL_SECONDS).contains(&ttl) {
                return Err(TokenError::InvalidLifetime(format!(
                    "ttl_seconds must be between {MIN_TTL_SECONDS} and {MAX_TTL_SECONDS}"
                )));
            }
        }
        Ok(Self { label, ..self })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StoredToken {
    pub id: String,
    pub label: String,
    pub salt_hex: String,
    pub verifier_hex: String,
    pub scopes: TokenScopes,
    pub created_at: u64,
    pub expires_at: Option<u64>,
    pub last_used_at: Option<u64>,
    pub session_only: bool,
    pub approved_client: Option<ApprovedClient>,
    #[serde(default)]
    pub revision: u64,
}

impl StoredToken {
    pub fn metadata(&self) -> TokenMetadata {
        TokenMetadata {
            id: self.id.clone(),
            label: self.label.clone(),
            scopes: self.scopes,
            created_at: self.created_at,
            expires_at: self.expires_at,
            last_used_at: self.last_used_at,
            session_only: self.session_only,
            approved_client: self.approved_client.clone(),
        }
    }

    pub fn is_expired(&self, now: u64) -> bool {
        self.expires_at.map(|exp| exp <= now).unwrap_or(false)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TokenMetadata {
    pub id: String,
    pub label: String,
    pub scopes: TokenScopes,
    pub created_at: u64,
    pub expires_at: Option<u64>,
    pub last_used_at: Option<u64>,
    pub session_only: bool,
    pub approved_client: Option<ApprovedClient>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreatedToken {
    pub token: String,
    pub metadata: TokenMetadata,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthenticatedToken {
    pub token_id: String,
    pub label: String,
    pub scopes: TokenScopes,
    pub approved_client: Option<ApprovedClient>,
    pub revision: u64,
}

impl AuthenticatedToken {
    pub fn allows(&self, scope: McpScope) -> bool {
        self.scopes.allows(scope)
    }
}

pub fn unix_now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub(crate) fn zeroize_bytes(bytes: &mut [u8]) {
    for byte in bytes.iter_mut() {
        unsafe {
            std::ptr::write_volatile(byte, 0);
        }
    }
    compiler_fence(Ordering::SeqCst);
}

pub(crate) fn zeroize_string(value: &mut String) {
    unsafe {
        for byte in value.as_bytes_mut() {
            std::ptr::write_volatile(byte, 0);
        }
    }
    compiler_fence(Ordering::SeqCst);
    value.clear();
}

pub(crate) fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= std::hint::black_box(*x ^ *y);
    }
    diff == 0
}

pub(crate) fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}

pub(crate) fn hex_decode(hex: &str) -> Option<Vec<u8>> {
    if hex.len() % 2 != 0 {
        return None;
    }
    let bytes = hex.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.as_chunks::<2>().0 {
        let high = hex_nibble(pair[0])?;
        let low = hex_nibble(pair[1])?;
        out.push((high << 4) | low);
    }
    Some(out)
}

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        _ => None,
    }
}

pub(crate) fn random_bytes(len: usize) -> Result<Vec<u8>, TokenError> {
    let mut buf = vec![0u8; len];
    getrandom::fill(&mut buf).map_err(|err| TokenError::Random(err.to_string()))?;
    Ok(buf)
}

pub(crate) fn random_hex(len: usize) -> Result<String, TokenError> {
    let mut bytes = random_bytes(len)?;
    let encoded = hex_encode(&bytes);
    zeroize_bytes(&mut bytes);
    Ok(encoded)
}

pub fn generate_token() -> Result<String, TokenError> {
    let mut bytes = random_bytes(TOKEN_BYTES)?;
    let mut token = String::with_capacity(TOKEN_PREFIX.len() + TOKEN_HEX_CHARS);
    token.push_str(TOKEN_PREFIX);
    token.push_str(&hex_encode(&bytes));
    zeroize_bytes(&mut bytes);
    Ok(token)
}

pub fn is_valid_token_format(token: &str) -> bool {
    if token.len() != TOKEN_PREFIX.len() + TOKEN_HEX_CHARS {
        return false;
    }
    let Some(hex) = token.strip_prefix(TOKEN_PREFIX) else {
        return false;
    };
    hex.bytes()
        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub(crate) fn hash_token(token: &str, salt: &[u8]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(salt);
    hasher.update(token.as_bytes());
    let digest = hasher.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_tokens_have_expected_shape_and_entropy() {
        let a = generate_token().unwrap();
        let b = generate_token().unwrap();
        assert!(is_valid_token_format(&a));
        assert!(is_valid_token_format(&b));
        assert_eq!(a.len(), TOKEN_PREFIX.len() + TOKEN_HEX_CHARS);
        assert_ne!(a, b);
        assert!(!is_valid_token_format("short"));
        assert!(!is_valid_token_format(&format!(
            "{TOKEN_PREFIX}{}",
            "z".repeat(TOKEN_HEX_CHARS)
        )));
        assert!(!is_valid_token_format(&a.to_uppercase()));
    }

    #[test]
    fn hex_roundtrip_and_constant_time_compare() {
        let data = [0u8, 1, 2, 253, 254, 255];
        let encoded = hex_encode(&data);
        assert_eq!(encoded, "000102fdfeff");
        assert_eq!(hex_decode(&encoded).unwrap(), data);
        assert!(hex_decode("0").is_none());
        assert!(hex_decode("zz").is_none());

        assert!(constant_time_eq(b"same", b"same"));
        assert!(!constant_time_eq(b"same", b"diff"));
        assert!(!constant_time_eq(b"same", b"sam"));
    }

    #[test]
    fn create_params_validate_label_scopes_and_lifetime() {
        let base = CreateTokenParams {
            label: "  Agent  ".into(),
            scopes: TokenScopes::standard(),
            persistent: false,
            ttl_seconds: None,
        };
        let normalized = base.clone().normalize().unwrap();
        assert_eq!(normalized.label, "Agent");
        assert!(!normalized.scopes.record_audio);

        let mut empty_label = base.clone();
        empty_label.label = "   ".into();
        assert!(matches!(
            empty_label.normalize(),
            Err(TokenError::InvalidLabel(_))
        ));

        let mut too_long = base.clone();
        too_long.label = "x".repeat(MAX_LABEL_CHARS + 1);
        assert!(matches!(
            too_long.normalize(),
            Err(TokenError::InvalidLabel(_))
        ));

        let mut control = base.clone();
        control.label = "bad\nlabel".into();
        assert!(matches!(
            control.normalize(),
            Err(TokenError::InvalidLabel(_))
        ));

        let mut no_scope = base.clone();
        no_scope.scopes = TokenScopes {
            metadata: false,
            screenshot: false,
            record_screen: false,
            record_audio: false,
            manage_recordings: false,
        };
        assert!(matches!(
            no_scope.normalize(),
            Err(TokenError::InvalidScopes(_))
        ));

        let mut persistent_no_ttl = base.clone();
        persistent_no_ttl.persistent = true;
        assert!(persistent_no_ttl.normalize().is_ok());

        let mut short_ttl = base.clone();
        short_ttl.ttl_seconds = Some(MIN_TTL_SECONDS - 1);
        assert!(matches!(
            short_ttl.normalize(),
            Err(TokenError::InvalidLifetime(_))
        ));

        let mut long_ttl = base.clone();
        long_ttl.ttl_seconds = Some(MAX_TTL_SECONDS + 1);
        assert!(matches!(
            long_ttl.normalize(),
            Err(TokenError::InvalidLifetime(_))
        ));

        let mut ninety_days = base.clone();
        ninety_days.ttl_seconds = Some(90 * 24 * 60 * 60);
        assert!(ninety_days.normalize().is_ok());

        let mut ok_persistent = base;
        ok_persistent.persistent = true;
        ok_persistent.ttl_seconds = Some(MIN_TTL_SECONDS);
        assert!(ok_persistent.normalize().is_ok());
    }

    #[test]
    fn hash_token_changes_with_salt_and_token() {
        let token = generate_token().unwrap();
        let salt_a = [1u8; SALT_BYTES];
        let salt_b = [2u8; SALT_BYTES];
        let hash_a = hash_token(&token, &salt_a);
        let hash_b = hash_token(&token, &salt_b);
        assert_ne!(hash_a, hash_b);
        assert!(constant_time_eq(&hash_a, &hash_token(&token, &salt_a)));
    }

    #[test]
    fn zeroize_clears_buffer() {
        let mut data = vec![1u8, 2, 3, 4];
        zeroize_bytes(&mut data);
        assert_eq!(data, vec![0, 0, 0, 0]);
    }
}
