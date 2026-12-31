use std::collections::HashMap;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use crate::peer::PeerIdentity;

use super::PendingApprovalInfo;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ApprovalDecision {
    Approved,
    Denied,
    Cancelled,
    TimedOut,
}

struct PendingRecord {
    info: PendingApprovalInfo,
    decision: Option<ApprovalDecision>,
}

struct ApprovalState {
    next_id: u64,
    pending: HashMap<u64, PendingRecord>,
}

pub(super) struct ApprovalBroker {
    state: Mutex<ApprovalState>,
    wake: Condvar,
}

impl ApprovalBroker {
    pub(super) fn new() -> Self {
        Self {
            state: Mutex::new(ApprovalState {
                next_id: 1,
                pending: HashMap::new(),
            }),
            wake: Condvar::new(),
        }
    }

    pub(super) fn request(
        &self,
        token_id: &str,
        token_label: &str,
        peer: &PeerIdentity,
        max_pending: usize,
    ) -> Option<u64> {
        let mut state = self.state.lock().ok()?;
        if state.pending.len() >= max_pending {
            return None;
        }
        let id = state.next_id;
        state.next_id = state.next_id.saturating_add(1);
        state.pending.insert(
            id,
            PendingRecord {
                info: PendingApprovalInfo {
                    id,
                    token_id: token_id.to_string(),
                    token_label: token_label.to_string(),
                    peer: peer.clone(),
                    requested_at: crate::token::unix_now_secs(),
                },
                decision: None,
            },
        );
        Some(id)
    }

    pub(super) fn wait(&self, id: u64, timeout: Duration) -> ApprovalDecision {
        let deadline = Instant::now() + timeout;
        let Ok(mut state) = self.state.lock() else {
            return ApprovalDecision::Cancelled;
        };
        loop {
            let decision = state.pending.get(&id).and_then(|record| record.decision);
            if let Some(decision) = decision {
                state.pending.remove(&id);
                return decision;
            }
            let now = Instant::now();
            if now >= deadline {
                state.pending.remove(&id);
                return ApprovalDecision::TimedOut;
            }
            let (guard, _) = match self.wake.wait_timeout(state, deadline - now) {
                Ok(result) => result,
                Err(poisoned) => {
                    let mut guard = poisoned.into_inner().0;
                    guard.pending.remove(&id);
                    return ApprovalDecision::Cancelled;
                }
            };
            state = guard;
        }
    }

    pub(super) fn resolve(&self, id: u64, approve: bool) -> bool {
        let Ok(mut state) = self.state.lock() else {
            return false;
        };
        let Some(record) = state.pending.get_mut(&id) else {
            return false;
        };
        if record.decision.is_some() {
            return false;
        }
        record.decision = Some(if approve {
            ApprovalDecision::Approved
        } else {
            ApprovalDecision::Denied
        });
        self.wake.notify_all();
        true
    }

    pub(super) fn cancel_token(&self, token_id: &str) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let mut changed = false;
        for record in state.pending.values_mut() {
            if record.info.token_id == token_id
                && record.decision != Some(ApprovalDecision::Cancelled)
            {
                record.decision = Some(ApprovalDecision::Cancelled);
                changed = true;
            }
        }
        if changed {
            self.wake.notify_all();
        }
    }

    pub(super) fn cancel_all(&self) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let mut changed = false;
        for record in state.pending.values_mut() {
            if record.decision.is_none() {
                record.decision = Some(ApprovalDecision::Cancelled);
                changed = true;
            }
        }
        if changed {
            self.wake.notify_all();
        }
    }

    pub(super) fn pending_infos(&self) -> Vec<PendingApprovalInfo> {
        let Ok(state) = self.state.lock() else {
            return Vec::new();
        };
        let mut items: Vec<PendingApprovalInfo> = state
            .pending
            .values()
            .filter(|record| record.decision.is_none())
            .map(|record| record.info.clone())
            .collect();
        items.sort_by_key(|info| info.id);
        items
    }
}
