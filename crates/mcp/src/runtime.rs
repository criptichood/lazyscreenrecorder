use serde::{Deserialize, Serialize};

use crate::peer::{ApprovedClient, PeerIdentity};
use crate::store::{default_tokens_path, TokenStore};
use crate::token::{
    unix_now_secs, AuthenticatedToken, CreateTokenParams, CreatedToken, TokenError, TokenMetadata,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct McpStateSnapshot {
    pub enabled: bool,
    pub tokens: Vec<TokenMetadata>,
}

#[derive(Debug)]
pub struct McpRuntime {
    enabled: bool,
    tokens: TokenStore,
}

impl McpRuntime {
    pub fn load() -> Result<Self, TokenError> {
        let path = default_tokens_path()?;
        let tokens = TokenStore::load(path)?;
        Ok(Self {
            enabled: false,
            tokens,
        })
    }

    pub fn load_or_memory() -> Self {
        Self::load().unwrap_or_else(|_| Self::in_memory())
    }

    pub fn in_memory() -> Self {
        Self {
            enabled: false,
            tokens: TokenStore::in_memory(),
        }
    }

    pub fn enabled(&self) -> bool {
        self.enabled
    }

    pub fn enable(&mut self) {
        self.enabled = true;
    }

    pub fn disable(&mut self) -> Result<(), TokenError> {
        self.enabled = false;
        self.tokens.purge_session_tokens()?;
        Ok(())
    }

    pub fn set_enabled(&mut self, enabled: bool) -> Result<(), TokenError> {
        if enabled {
            self.enable();
            Ok(())
        } else {
            self.disable()
        }
    }

    pub fn create_token(&mut self, params: CreateTokenParams) -> Result<CreatedToken, TokenError> {
        if !self.enabled {
            return Err(TokenError::Disabled);
        }
        self.tokens.create_token(params)
    }

    pub fn rotate_token(&mut self, token_id: &str) -> Result<CreatedToken, TokenError> {
        if !self.enabled {
            return Err(TokenError::Disabled);
        }
        self.tokens.rotate_token(token_id)
    }

    pub fn revoke_token(&mut self, token_id: &str) -> Result<bool, TokenError> {
        self.tokens.revoke_token(token_id)
    }

    pub fn revoke_all(&mut self) -> Result<usize, TokenError> {
        self.tokens.revoke_all()
    }

    pub fn verify_token(&mut self, raw: &str) -> Result<Option<AuthenticatedToken>, TokenError> {
        if !self.enabled {
            return Ok(None);
        }
        self.tokens.verify_token(raw)
    }

    pub fn is_token_active(&mut self, token_id: &str) -> Result<bool, TokenError> {
        if !self.enabled {
            return Ok(false);
        }
        self.tokens.is_token_active(token_id)
    }

    pub fn is_token_active_with_revision(
        &mut self,
        token_id: &str,
        revision: u64,
    ) -> Result<bool, TokenError> {
        if !self.enabled {
            return Ok(false);
        }
        self.tokens
            .is_token_active_at_revision(token_id, revision, unix_now_secs())
    }

    pub fn approve_client_for_token(
        &mut self,
        token_id: &str,
        peer: &PeerIdentity,
    ) -> Result<(), TokenError> {
        let approved = ApprovedClient::from_peer(peer, unix_now_secs())
            .map_err(|err| TokenError::InvalidApproval(err.to_string()))?;
        self.tokens.set_approved_client(token_id, Some(approved))
    }

    pub fn approve_client_for_token_with_revision(
        &mut self,
        token_id: &str,
        revision: u64,
        peer: &PeerIdentity,
    ) -> Result<(), TokenError> {
        let approved = ApprovedClient::from_peer(peer, unix_now_secs())
            .map_err(|err| TokenError::InvalidApproval(err.to_string()))?;
        self.tokens
            .set_approved_client_at_revision(token_id, revision, Some(approved))
    }

    pub fn clear_client_approval(&mut self, token_id: &str) -> Result<(), TokenError> {
        self.tokens.set_approved_client(token_id, None)
    }

    pub fn snapshot(&self) -> McpStateSnapshot {
        McpStateSnapshot {
            enabled: self.enabled,
            tokens: self.tokens.list_metadata(unix_now_secs()),
        }
    }

    pub fn tokens(&self) -> &TokenStore {
        &self.tokens
    }

    pub fn tokens_mut(&mut self) -> &mut TokenStore {
        &mut self.tokens
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::TokenScopes;

    fn params(label: &str) -> CreateTokenParams {
        CreateTokenParams {
            label: label.into(),
            scopes: TokenScopes::standard(),
            persistent: false,
            ttl_seconds: None,
        }
    }

    #[test]
    fn runtime_defaults_disabled_and_resets_off() {
        let mut runtime = McpRuntime::in_memory();
        assert!(!runtime.enabled());
        assert!(!runtime.snapshot().enabled);
        assert!(matches!(
            runtime.create_token(params("Agent")),
            Err(TokenError::Disabled)
        ));

        runtime.enable();
        let created = runtime.create_token(params("Agent")).unwrap();
        assert!(runtime.verify_token(&created.token).unwrap().is_some());

        runtime.disable().unwrap();
        assert!(!runtime.enabled());
        assert!(runtime.verify_token(&created.token).unwrap().is_none());
        assert!(runtime.snapshot().tokens.is_empty());
    }

    #[test]
    fn approval_and_revocation_work_when_enabled_and_disabled() {
        let mut runtime = McpRuntime::in_memory();
        runtime.enable();
        let created = runtime.create_token(params("Agent")).unwrap();
        let peer = PeerIdentity {
            uid: 501,
            pid: 55,
            bridge_path: "/Applications/LazyScreenRecorder.app/Contents/MacOS/lsr-mcp".into(),
            bridge_identifier: Some("lsr-mcp".into()),
            bridge_requirement: Some("identifier \"lsr-mcp\"".into()),
            parent_name: Some("Agent".into()),
            parent_identifier: None,
        };
        runtime
            .approve_client_for_token(&created.metadata.id, &peer)
            .unwrap();
        let auth = runtime.verify_token(&created.token).unwrap().unwrap();
        assert!(auth.approved_client.is_some());

        runtime.disable().unwrap();
        assert!(runtime.revoke_token(&created.metadata.id).unwrap() == false);
        runtime.enable();
        let created = runtime.create_token(params("Agent 2")).unwrap();
        assert!(runtime.revoke_token(&created.metadata.id).unwrap());
        assert!(runtime.snapshot().tokens.is_empty());
    }
}
