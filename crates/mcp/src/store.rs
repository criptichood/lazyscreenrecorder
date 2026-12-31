use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::peer::ApprovedClient;
use crate::token::{
    constant_time_eq, generate_token, hash_token, hex_decode, hex_encode, is_valid_token_format,
    random_bytes, random_hex, unix_now_secs, zeroize_bytes, AuthenticatedToken, CreateTokenParams,
    CreatedToken, StoredToken, TokenError, TokenMetadata, MAX_LABEL_CHARS, SALT_BYTES,
    TOKEN_STORE_SCHEMA_VERSION,
};

const VERIFIER_BYTES: usize = 32;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct TokenStoreFile {
    schema_version: u32,
    tokens: Vec<StoredToken>,
}

pub fn default_runtime_dir() -> Result<PathBuf, TokenError> {
    let base = dirs::data_dir()
        .or_else(dirs::config_dir)
        .ok_or(TokenError::NoDataDir)?;
    Ok(base.join("LazyScreenRecorder"))
}

pub fn default_tokens_path() -> Result<PathBuf, TokenError> {
    Ok(default_runtime_dir()?.join("mcp_tokens.json"))
}

pub fn default_socket_path() -> Result<PathBuf, TokenError> {
    Ok(default_runtime_dir()?.join("mcp.sock"))
}

#[derive(Debug)]
pub struct TokenStore {
    path: Option<PathBuf>,
    tokens: Vec<StoredToken>,
}

impl TokenStore {
    pub fn in_memory() -> Self {
        Self {
            path: None,
            tokens: Vec::new(),
        }
    }

    pub fn load(path: PathBuf) -> Result<Self, TokenError> {
        ensure_private_dir(path.parent().ok_or_else(|| {
            TokenError::InvalidStore("token store has no parent directory".into())
        })?)?;
        let meta = match fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(err) if err.kind() == io::ErrorKind::NotFound => {
                return Ok(Self {
                    path: Some(path),
                    tokens: Vec::new(),
                });
            }
            Err(err) => return Err(err.into()),
        };
        if meta.file_type().is_symlink() {
            return Err(TokenError::SymlinkNotAllowed(path.display().to_string()));
        }
        if !meta.file_type().is_file() {
            return Err(TokenError::InvalidStore(
                "token store must be a regular file".into(),
            ));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if meta.permissions().mode() & 0o077 != 0 {
                return Err(TokenError::InsecurePermissions);
            }
        }
        crate::transport::verify_private_path_owner(&path)?;

        let raw = fs::read_to_string(&path)?;
        let file: TokenStoreFile = serde_json::from_str(&raw)?;
        if file.schema_version != TOKEN_STORE_SCHEMA_VERSION {
            return Err(TokenError::InvalidStore(format!(
                "unsupported token store schema version {}",
                file.schema_version
            )));
        }

        let now = unix_now_secs();
        let original_len = file.tokens.len();
        let mut tokens = Vec::with_capacity(file.tokens.len());
        for token in file.tokens {
            validate_stored_token(&token)?;
            if token.session_only || token.is_expired(now) {
                continue;
            }
            tokens.push(token);
        }
        let store = Self {
            path: Some(path),
            tokens,
        };
        if store.tokens.len() != original_len {
            store.persist_tokens(&store.tokens)?;
        }
        Ok(store)
    }

    pub fn path(&self) -> Option<&Path> {
        self.path.as_deref()
    }

    pub fn len(&self) -> usize {
        self.tokens.len()
    }

    pub fn is_empty(&self) -> bool {
        self.tokens.is_empty()
    }

    pub fn create_token(&mut self, params: CreateTokenParams) -> Result<CreatedToken, TokenError> {
        self.create_token_at(params, unix_now_secs())
    }

    pub fn create_token_at(
        &mut self,
        params: CreateTokenParams,
        now: u64,
    ) -> Result<CreatedToken, TokenError> {
        let params = params.normalize()?;
        let id = random_hex(16)?;
        let token = generate_token()?;
        let mut salt = random_bytes(SALT_BYTES)?;
        let salt_hex = hex_encode(&salt);
        let verifier = hash_token(&token, &salt);
        zeroize_bytes(&mut salt);
        let record = StoredToken {
            id,
            label: params.label,
            salt_hex,
            verifier_hex: hex_encode(&verifier),
            scopes: params.scopes,
            created_at: now,
            expires_at: params.ttl_seconds.map(|ttl| now.saturating_add(ttl)),
            last_used_at: None,
            session_only: !params.persistent,
            approved_client: None,
            revision: 1,
        };
        let mut next = self.tokens.clone();
        next.push(record.clone());
        self.persist_tokens(&next)?;
        self.tokens = next;
        Ok(CreatedToken {
            token,
            metadata: record.metadata(),
        })
    }

    pub fn rotate_token(&mut self, token_id: &str) -> Result<CreatedToken, TokenError> {
        self.rotate_token_at(token_id, unix_now_secs())
    }

    pub fn rotate_token_at(
        &mut self,
        token_id: &str,
        now: u64,
    ) -> Result<CreatedToken, TokenError> {
        let mut next = self.tokens.clone();
        let record = next
            .iter_mut()
            .find(|record| record.id == token_id)
            .ok_or(TokenError::NotFound)?;
        let ttl = record
            .expires_at
            .map(|expires_at| expires_at.saturating_sub(record.created_at));
        let token = generate_token()?;
        let mut salt = random_bytes(SALT_BYTES)?;
        let salt_hex = hex_encode(&salt);
        let verifier = hash_token(&token, &salt);
        zeroize_bytes(&mut salt);
        record.salt_hex = salt_hex;
        record.verifier_hex = hex_encode(&verifier);
        record.created_at = now;
        record.expires_at = ttl.map(|ttl| now.saturating_add(ttl));
        record.last_used_at = None;
        record.approved_client = None;
        record.revision = record.revision.saturating_add(1).max(1);
        let metadata = record.metadata();
        self.persist_tokens(&next)?;
        self.tokens = next;
        Ok(CreatedToken { token, metadata })
    }

    pub fn revoke_token(&mut self, token_id: &str) -> Result<bool, TokenError> {
        let mut next = self.tokens.clone();
        let original_len = next.len();
        next.retain(|record| record.id != token_id);
        if next.len() == original_len {
            return Ok(false);
        }
        self.persist_tokens(&next)?;
        self.tokens = next;
        Ok(true)
    }

    pub fn revoke_all(&mut self) -> Result<usize, TokenError> {
        let count = self.tokens.len();
        if count == 0 {
            return Ok(0);
        }
        let next = Vec::new();
        self.persist_tokens(&next)?;
        self.tokens = next;
        Ok(count)
    }

    pub fn purge_session_tokens(&mut self) -> Result<usize, TokenError> {
        let count = self
            .tokens
            .iter()
            .filter(|record| record.session_only)
            .count();
        if count == 0 {
            return Ok(0);
        }
        let next: Vec<StoredToken> = self
            .tokens
            .iter()
            .filter(|record| !record.session_only)
            .cloned()
            .collect();
        self.persist_tokens(&next)?;
        self.tokens = next;
        Ok(count)
    }

    pub fn purge_expired(&mut self, now: u64) -> Result<usize, TokenError> {
        let count = self
            .tokens
            .iter()
            .filter(|record| record.is_expired(now))
            .count();
        if count == 0 {
            return Ok(0);
        }
        let next: Vec<StoredToken> = self
            .tokens
            .iter()
            .filter(|record| !record.is_expired(now))
            .cloned()
            .collect();
        self.persist_tokens(&next)?;
        self.tokens = next;
        Ok(count)
    }

    pub fn verify_token(&mut self, raw: &str) -> Result<Option<AuthenticatedToken>, TokenError> {
        self.verify_token_at(raw, unix_now_secs())
    }

    pub fn verify_token_at(
        &mut self,
        raw: &str,
        now: u64,
    ) -> Result<Option<AuthenticatedToken>, TokenError> {
        self.purge_expired(now)?;
        if !is_valid_token_format(raw) {
            return Ok(None);
        }

        let mut matched_index = None;
        for (index, record) in self.tokens.iter().enumerate() {
            let salt = hex_decode(&record.salt_hex)
                .ok_or_else(|| TokenError::InvalidStore("malformed token salt".into()))?;
            let expected = hex_decode(&record.verifier_hex)
                .ok_or_else(|| TokenError::InvalidStore("malformed token verifier".into()))?;
            if salt.len() != SALT_BYTES || expected.len() != VERIFIER_BYTES {
                return Err(TokenError::InvalidStore(
                    "malformed token verifier lengths".into(),
                ));
            }
            let computed = hash_token(raw, &salt);
            if constant_time_eq(&computed, &expected) {
                matched_index = Some(index);
            }
        }
        let Some(index) = matched_index else {
            return Ok(None);
        };

        let mut next = self.tokens.clone();
        next[index].last_used_at = Some(now);
        self.persist_tokens(&next)?;
        self.tokens = next;
        let record = &self.tokens[index];
        Ok(Some(AuthenticatedToken {
            token_id: record.id.clone(),
            label: record.label.clone(),
            scopes: record.scopes,
            approved_client: record.approved_client.clone(),
            revision: record.revision,
        }))
    }

    pub fn is_token_active(&mut self, token_id: &str) -> Result<bool, TokenError> {
        self.is_token_active_at(token_id, unix_now_secs())
    }

    pub fn is_token_active_at(&mut self, token_id: &str, now: u64) -> Result<bool, TokenError> {
        self.purge_expired(now)?;
        Ok(self.tokens.iter().any(|record| record.id == token_id))
    }

    pub fn is_token_active_at_revision(
        &mut self,
        token_id: &str,
        revision: u64,
        now: u64,
    ) -> Result<bool, TokenError> {
        self.purge_expired(now)?;
        Ok(self
            .tokens
            .iter()
            .any(|record| record.id == token_id && record.revision == revision))
    }

    pub fn list_metadata(&self, now: u64) -> Vec<TokenMetadata> {
        self.tokens
            .iter()
            .filter(|record| !record.is_expired(now))
            .map(StoredToken::metadata)
            .collect()
    }

    pub fn set_approved_client(
        &mut self,
        token_id: &str,
        approved: Option<ApprovedClient>,
    ) -> Result<(), TokenError> {
        let mut next = self.tokens.clone();
        let record = next
            .iter_mut()
            .find(|record| record.id == token_id)
            .ok_or(TokenError::NotFound)?;
        record.approved_client = approved;
        self.persist_tokens(&next)?;
        self.tokens = next;
        Ok(())
    }

    pub fn set_approved_client_at_revision(
        &mut self,
        token_id: &str,
        revision: u64,
        approved: Option<ApprovedClient>,
    ) -> Result<(), TokenError> {
        let mut next = self.tokens.clone();
        let record = next
            .iter_mut()
            .find(|record| record.id == token_id)
            .ok_or(TokenError::NotFound)?;
        if record.revision != revision {
            return Err(TokenError::TokenChanged);
        }
        record.approved_client = approved;
        self.persist_tokens(&next)?;
        self.tokens = next;
        Ok(())
    }

    fn persist_tokens(&self, tokens: &[StoredToken]) -> Result<(), TokenError> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        let file = TokenStoreFile {
            schema_version: TOKEN_STORE_SCHEMA_VERSION,
            tokens: tokens
                .iter()
                .filter(|record| !record.session_only)
                .cloned()
                .collect(),
        };
        let bytes = serde_json::to_vec_pretty(&file)?;
        write_private_atomic(path, &bytes)
    }
}

fn validate_stored_token(record: &StoredToken) -> Result<(), TokenError> {
    if record.id.is_empty()
        || record.id.len() > 64
        || !record
            .id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(TokenError::InvalidStore("invalid token id".into()));
    }
    if record.label.trim().is_empty()
        || record.label.chars().count() > MAX_LABEL_CHARS
        || record.label.chars().any(|c| c.is_control())
    {
        return Err(TokenError::InvalidStore("invalid token label".into()));
    }
    if !record.scopes.any() {
        return Err(TokenError::InvalidStore("token has no scopes".into()));
    }
    let salt = hex_decode(&record.salt_hex)
        .ok_or_else(|| TokenError::InvalidStore("malformed token salt".into()))?;
    let verifier = hex_decode(&record.verifier_hex)
        .ok_or_else(|| TokenError::InvalidStore("malformed token verifier".into()))?;
    if salt.len() != SALT_BYTES || verifier.len() != VERIFIER_BYTES {
        return Err(TokenError::InvalidStore(
            "malformed token verifier lengths".into(),
        ));
    }
    Ok(())
}

fn ensure_private_dir(dir: &Path) -> Result<(), TokenError> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

fn write_private_atomic(path: &Path, bytes: &[u8]) -> Result<(), TokenError> {
    let parent = path
        .parent()
        .ok_or_else(|| TokenError::InvalidStore("token store has no parent directory".into()))?;
    ensure_private_dir(parent)?;
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => {
            return Err(TokenError::SymlinkNotAllowed(path.display().to_string()));
        }
        Ok(meta) if !meta.file_type().is_file() => {
            return Err(TokenError::InvalidStore(
                "token store must be a regular file".into(),
            ));
        }
        Ok(_) => {}
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => return Err(err.into()),
    }

    let suffix = random_hex(12)?;
    let tmp_path = parent.join(format!(".mcp_tokens.{suffix}.tmp"));
    let result = (|| -> Result<(), TokenError> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&tmp_path, path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
        }
        crate::transport::verify_private_path_owner(path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::peer::{evaluate_peer, PeerAuthDecision, PeerIdentity};
    use crate::protocol::TokenScopes;
    use crate::token::TOKEN_PREFIX;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    fn temp_path(name: &str) -> PathBuf {
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "lsr_mcp_store_{}_{}_{}",
            std::process::id(),
            name,
            seq
        ));
        let _ = fs::remove_dir_all(&dir);
        dir.join("mcp_tokens.json")
    }

    fn params(label: &str, persistent: bool, ttl_seconds: Option<u64>) -> CreateTokenParams {
        CreateTokenParams {
            label: label.into(),
            scopes: TokenScopes::standard(),
            persistent,
            ttl_seconds,
        }
    }

    #[test]
    fn create_and_verify_token_roundtrip() {
        let mut store = TokenStore::in_memory();
        let created = store
            .create_token_at(params("Agent A", false, None), 1_000)
            .unwrap();
        assert!(is_valid_token_format(&created.token));
        assert!(created.metadata.session_only);
        assert_eq!(created.metadata.label, "Agent A");
        assert_eq!(store.len(), 1);
        assert!(store
            .verify_token_at("not-a-token", 1_000)
            .unwrap()
            .is_none());
        assert!(store
            .verify_token_at(&format!("{TOKEN_PREFIX}{}", "0".repeat(64)), 1_000)
            .unwrap()
            .is_none());
        let auth = store
            .verify_token_at(&created.token, 1_010)
            .unwrap()
            .unwrap();
        assert_eq!(auth.token_id, created.metadata.id);
        assert_eq!(auth.label, "Agent A");
        assert!(auth.allows(crate::protocol::McpScope::Screenshot));
        assert!(!auth.allows(crate::protocol::McpScope::RecordAudio));
        let listed = store.list_metadata(1_010);
        assert_eq!(listed[0].last_used_at, Some(1_010));
        assert!(store
            .verify_token_at(&created.token, 1_020)
            .unwrap()
            .is_some());
    }

    #[test]
    fn persistent_store_is_hashed_private_and_survives_reload() {
        let path = temp_path("persistent");
        let now = unix_now_secs();
        let mut store = TokenStore::load(path.clone()).unwrap();
        let created = store
            .create_token_at(params("Persistent", true, Some(600)), now)
            .unwrap();
        let session = store
            .create_token_at(params("Session", false, None), now)
            .unwrap();
        assert!(!created.metadata.session_only);
        assert!(session.metadata.session_only);

        let raw = fs::read_to_string(&path).unwrap();
        assert!(!raw.contains(&created.token));
        assert!(!raw.contains(&session.token));
        assert!(raw.contains("Persistent"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let file_mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(file_mode, 0o600);
            let dir_mode = fs::metadata(path.parent().unwrap())
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(dir_mode, 0o700);
        }

        let mut store = TokenStore::load(path.clone()).unwrap();
        assert_eq!(store.len(), 1);
        assert!(store
            .verify_token_at(&session.token, now)
            .unwrap()
            .is_none());
        let fresh = store
            .create_token_at(params("Fresh", true, Some(600)), now)
            .unwrap();
        assert!(store
            .verify_token_at(&created.token, now + 1)
            .unwrap()
            .is_some());
        assert!(store
            .verify_token_at(&fresh.token, now + 1)
            .unwrap()
            .is_some());
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn persistent_never_expiring_token_survives_reload_and_rotation() {
        let path = temp_path("never-expiring");
        let now = 1_000_u64;
        let mut store = TokenStore::load(path.clone()).unwrap();
        let created = store
            .create_token_at(params("Always On", true, None), now)
            .unwrap();
        assert!(!created.metadata.session_only);
        assert!(created.metadata.expires_at.is_none());
        assert!(store
            .verify_token_at(&created.token, now + 1_000_000_000)
            .unwrap()
            .is_some());

        let mut reloaded = TokenStore::load(path.clone()).unwrap();
        let auth = reloaded
            .verify_token_at(&created.token, now + 1_000_000_000)
            .unwrap()
            .unwrap();
        let rotated = reloaded
            .rotate_token_at(&auth.token_id, now + 1_000_000_001)
            .unwrap();
        assert!(rotated.metadata.expires_at.is_none());
        assert!(reloaded
            .verify_token_at(&rotated.token, now + 2_000_000_000)
            .unwrap()
            .is_some());
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn expiry_rotation_revocation_and_purge() {
        let mut store = TokenStore::in_memory();
        let expiring = store
            .create_token_at(params("Expiring", false, Some(60)), 100)
            .unwrap();
        assert!(store
            .verify_token_at(&expiring.token, 159)
            .unwrap()
            .is_some());
        assert_eq!(store.purge_expired(160).unwrap(), 1);
        assert!(store
            .verify_token_at(&expiring.token, 160)
            .unwrap()
            .is_none());

        let persistent = store
            .create_token_at(params("Persistent", true, Some(60)), 1_000)
            .unwrap();
        let session = store
            .create_token_at(params("Session", false, None), 1_000)
            .unwrap();
        let auth = store
            .verify_token_at(&persistent.token, 1_001)
            .unwrap()
            .unwrap();
        let peer = PeerIdentity {
            uid: 501,
            pid: 1,
            bridge_path: "/Applications/LazyScreenRecorder.app/Contents/MacOS/lsr-mcp".into(),
            bridge_identifier: Some("lsr-mcp".into()),
            bridge_requirement: Some("identifier \"lsr-mcp\"".into()),
            parent_name: Some("Agent".into()),
            parent_identifier: None,
        };
        let approved = ApprovedClient::from_peer(&peer, 1_001).unwrap();
        store
            .set_approved_client(&auth.token_id, Some(approved.clone()))
            .unwrap();
        let auth2 = store
            .verify_token_at(&persistent.token, 1_002)
            .unwrap()
            .unwrap();
        assert_eq!(auth2.approved_client, Some(approved.clone()));

        let rotated = store.rotate_token_at(&auth.token_id, 1_010).unwrap();
        assert_ne!(rotated.token, persistent.token);
        assert_eq!(rotated.metadata.expires_at, Some(1_070));
        assert!(rotated.metadata.approved_client.is_none());
        assert!(store
            .verify_token_at(&persistent.token, 1_010)
            .unwrap()
            .is_none());
        let rotated_auth = store
            .verify_token_at(&rotated.token, 1_010)
            .unwrap()
            .unwrap();
        assert_eq!(rotated_auth.revision, 2);
        assert_eq!(
            evaluate_peer(rotated_auth.approved_client.as_ref(), &peer, 501),
            PeerAuthDecision::FirstUseApprovalRequired
        );
        assert!(matches!(
            store.set_approved_client_at_revision(&rotated.metadata.id, 1, Some(approved.clone())),
            Err(TokenError::TokenChanged)
        ));

        assert_eq!(store.purge_session_tokens().unwrap(), 1);
        assert!(store
            .verify_token_at(&session.token, 1_010)
            .unwrap()
            .is_none());
        assert!(store
            .verify_token_at(&rotated.token, 1_010)
            .unwrap()
            .is_some());

        assert!(store.revoke_token(&rotated.metadata.id).unwrap());
        assert!(!store.revoke_token(&rotated.metadata.id).unwrap());
        assert!(store.is_empty());
        let again = store
            .create_token_at(params("Again", false, None), 2_000)
            .unwrap();
        assert_eq!(store.revoke_all().unwrap(), 1);
        assert!(store
            .verify_token_at(&again.token, 2_000)
            .unwrap()
            .is_none());
    }

    #[test]
    fn load_rejects_corrupt_unsupported_and_malformed_store() {
        let path = temp_path("corrupt");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        #[cfg(unix)]
        use std::os::unix::fs::PermissionsExt;
        #[cfg(unix)]
        let make_private = |path: &Path| {
            fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
        };
        fs::write(&path, b"not json").unwrap();
        #[cfg(unix)]
        make_private(&path);
        assert!(matches!(
            TokenStore::load(path.clone()),
            Err(TokenError::Json(_))
        ));

        fs::write(
            &path,
            serde_json::to_vec(&TokenStoreFile {
                schema_version: 99,
                tokens: Vec::new(),
            })
            .unwrap(),
        )
        .unwrap();
        #[cfg(unix)]
        make_private(&path);
        assert!(matches!(
            TokenStore::load(path.clone()),
            Err(TokenError::InvalidStore(_))
        ));

        let bad_token = StoredToken {
            id: "abc".into(),
            label: "Bad".into(),
            salt_hex: "zz".into(),
            verifier_hex: "00".into(),
            scopes: TokenScopes::standard(),
            created_at: 0,
            expires_at: Some(100),
            last_used_at: None,
            session_only: false,
            approved_client: None,
            revision: 1,
        };
        fs::write(
            &path,
            serde_json::to_vec(&TokenStoreFile {
                schema_version: TOKEN_STORE_SCHEMA_VERSION,
                tokens: vec![bad_token],
            })
            .unwrap(),
        )
        .unwrap();
        #[cfg(unix)]
        make_private(&path);
        assert!(matches!(
            TokenStore::load(path.clone()),
            Err(TokenError::InvalidStore(_))
        ));
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn load_rejects_open_permissions_and_symlink() {
        use std::os::unix::fs::{symlink, PermissionsExt};

        let path = temp_path("unix_perms");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"{\"schema_version\":1,\"tokens\":[]}").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(matches!(
            TokenStore::load(path.clone()),
            Err(TokenError::InsecurePermissions)
        ));

        let target = path.parent().unwrap().join("target.json");
        fs::write(&target, b"{\"schema_version\":1,\"tokens\":[]}").unwrap();
        let link = path.parent().unwrap().join("link.json");
        symlink(&target, &link).unwrap();
        assert!(matches!(
            TokenStore::load(link),
            Err(TokenError::SymlinkNotAllowed(_))
        ));
        let _ = fs::remove_dir_all(path.parent().unwrap());
    }
}
