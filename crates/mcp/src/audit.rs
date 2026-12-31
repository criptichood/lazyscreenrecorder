use std::collections::VecDeque;

use serde::{Deserialize, Serialize};

use crate::token::unix_now_secs;

pub const MAX_AUDIT_ENTRIES: usize = 256;
const MAX_SUMMARY_CHARS: usize = 160;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AuditEntry {
    pub timestamp: u64,
    pub token_label: Option<String>,
    pub action: String,
    pub target: Option<String>,
    pub outcome: String,
}

#[derive(Debug, Clone)]
pub struct AuditLog {
    capacity: usize,
    entries: VecDeque<AuditEntry>,
}

impl Default for AuditLog {
    fn default() -> Self {
        Self::new(MAX_AUDIT_ENTRIES)
    }
}

impl AuditLog {
    pub fn new(capacity: usize) -> Self {
        Self {
            capacity: capacity.max(1),
            entries: VecDeque::new(),
        }
    }

    pub fn record(
        &mut self,
        token_label: Option<&str>,
        action: &str,
        target: Option<&str>,
        outcome: &str,
    ) {
        if self.entries.len() >= self.capacity {
            self.entries.pop_front();
        }
        self.entries.push_back(AuditEntry {
            timestamp: unix_now_secs(),
            token_label: token_label.map(sanitize_summary),
            action: sanitize_summary(action),
            target: target.map(sanitize_summary),
            outcome: sanitize_summary(outcome),
        });
    }

    pub fn entries(&self) -> Vec<AuditEntry> {
        self.entries.iter().cloned().collect()
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }
}

fn sanitize_summary(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::new();
    let mut i = 0;
    let mut written = 0;
    while i < bytes.len() && written < MAX_SUMMARY_CHARS {
        if bytes[i..].starts_with(b"lsrmcp_")
            && i + 71 <= bytes.len()
            && bytes[i + 7..i + 71]
                .iter()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(b))
        {
            out.push_str("[redacted]");
            written += 10;
            i += 71;
            continue;
        }
        let ch = input[i..].chars().next().unwrap_or('\u{fffd}');
        i += ch.len_utf8();
        if ch.is_control() {
            out.push(' ');
        } else {
            out.push(ch);
        }
        written += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audit_log_is_bounded() {
        let mut log = AuditLog::new(3);
        for i in 0..5 {
            log.record(
                Some("Agent"),
                "tool_call",
                Some(&format!("display {}", i)),
                "ok",
            );
        }
        let entries = log.entries();
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].target.as_deref(), Some("display 2"));
        assert_eq!(entries[2].target.as_deref(), Some("display 4"));
        log.clear();
        assert!(log.is_empty());
    }

    #[test]
    fn audit_redacts_tokens_and_control_characters() {
        let token = format!("lsrmcp_{}", "a".repeat(64));
        let mut log = AuditLog::new(4);
        log.record(
            Some("Agent\nName"),
            "auth",
            Some(&format!("bad {token}")),
            &format!("got {token}"),
        );
        let entry = &log.entries()[0];
        assert_eq!(entry.token_label.as_deref(), Some("Agent Name"));
        assert!(!entry.outcome.contains("lsrmcp_"));
        assert!(entry.outcome.contains("[redacted]"));
        assert!(!entry.target.as_deref().unwrap().contains(&token));
    }
}
