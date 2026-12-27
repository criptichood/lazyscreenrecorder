use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum PeerError {
    #[error("invalid peer identity: {0}")]
    InvalidPeer(String),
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
