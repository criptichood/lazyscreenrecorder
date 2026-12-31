use std::collections::HashMap;
use std::time::Duration;

struct RateWindow {
    started_ms: u64,
    count: u32,
}

pub(super) struct RateLimiter {
    limit: u32,
    window_ms: u64,
    windows: HashMap<String, RateWindow>,
}

impl RateLimiter {
    pub(super) fn new(limit: u32, window: Duration) -> Self {
        Self {
            limit: limit.max(1),
            window_ms: window.as_millis().max(1) as u64,
            windows: HashMap::new(),
        }
    }

    pub(super) fn allow(&mut self, token_id: &str, now_ms: u64) -> bool {
        if self.windows.len() > 512 {
            self.windows
                .retain(|_, window| now_ms.saturating_sub(window.started_ms) < self.window_ms);
        }
        let window = self
            .windows
            .entry(token_id.to_string())
            .or_insert(RateWindow {
                started_ms: now_ms,
                count: 0,
            });
        if now_ms.saturating_sub(window.started_ms) >= self.window_ms {
            window.started_ms = now_ms;
            window.count = 0;
        }
        if window.count >= self.limit {
            return false;
        }
        window.count = window.count.saturating_add(1);
        true
    }
}
