//! Per-client-IP abuse limits: concurrent WebSocket connections, and how fast one
//! address may create pairing codes. Everything is in memory and self-cleaning.

use std::collections::{HashMap, VecDeque};
use std::net::IpAddr;
use std::time::{Duration, Instant};

const WINDOW: Duration = Duration::from_secs(60);

#[derive(Debug)]
pub struct IpLimits {
    max_connections: u32,
    max_creates_per_minute: usize,
    connections: HashMap<IpAddr, u32>,
    creates: HashMap<IpAddr, VecDeque<Instant>>,
}

impl IpLimits {
    pub fn new(max_connections: u32, max_creates_per_minute: usize) -> Self {
        Self {
            max_connections,
            max_creates_per_minute,
            connections: HashMap::new(),
            creates: HashMap::new(),
        }
    }

    /// Count a new connection from `ip`, unless it already has too many open.
    pub fn try_connect(&mut self, ip: IpAddr) -> bool {
        let n = self.connections.entry(ip).or_insert(0);
        if *n >= self.max_connections {
            return false;
        }
        *n += 1;
        true
    }

    pub fn disconnect(&mut self, ip: IpAddr) {
        if let Some(n) = self.connections.get_mut(&ip) {
            *n = n.saturating_sub(1);
            if *n == 0 {
                self.connections.remove(&ip);
            }
        }
    }

    /// May `ip` create another pairing code now? (sliding one-minute window)
    pub fn allow_create(&mut self, ip: IpAddr, now: Instant) -> bool {
        let times = self.creates.entry(ip).or_default();
        while times.front().is_some_and(|t| now.duration_since(*t) >= WINDOW) {
            times.pop_front();
        }
        if times.len() >= self.max_creates_per_minute {
            return false;
        }
        times.push_back(now);
        true
    }

    /// Forget create-history older than the window (call periodically).
    pub fn sweep(&mut self, now: Instant) {
        self.creates
            .retain(|_, times| times.back().is_some_and(|t| now.duration_since(*t) < WINDOW));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(n: u8) -> IpAddr {
        IpAddr::from([10, 0, 0, n])
    }

    #[test]
    fn caps_concurrent_connections_per_ip() {
        let mut l = IpLimits::new(2, 10);
        assert!(l.try_connect(ip(1)));
        assert!(l.try_connect(ip(1)));
        assert!(!l.try_connect(ip(1)), "third connection refused");
        assert!(l.try_connect(ip(2)), "other addresses unaffected");
        l.disconnect(ip(1));
        assert!(l.try_connect(ip(1)), "a slot frees up on disconnect");
    }

    #[test]
    fn rate_limits_code_creation_with_a_sliding_window() {
        let mut l = IpLimits::new(10, 3);
        let t0 = Instant::now();
        assert!(l.allow_create(ip(1), t0));
        assert!(l.allow_create(ip(1), t0));
        assert!(l.allow_create(ip(1), t0));
        assert!(!l.allow_create(ip(1), t0 + Duration::from_secs(30)));
        assert!(l.allow_create(ip(2), t0), "per address");
        assert!(l.allow_create(ip(1), t0 + WINDOW), "window slides");
    }

    #[test]
    fn sweep_forgets_old_history() {
        let mut l = IpLimits::new(10, 3);
        let t0 = Instant::now();
        l.allow_create(ip(1), t0);
        l.sweep(t0 + WINDOW);
        assert!(l.creates.is_empty());
    }
}
