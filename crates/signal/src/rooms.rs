//! In-memory room registry. Pure bookkeeping: no I/O and no clocks of its own
//! (callers pass `now`), so every rule here is unit-tested deterministically.
//!
//! A room pairs exactly one host (the PC, which shows the QR code) with one
//! guest (the phone). It is single use: once a guest joins, nobody else can.
//! Either side can come back after a dropped connection by presenting the
//! secret token it was given, which is how a phone resumes after it locks.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use crate::ids::{ct_eq, random_hex};

pub type ConnId = u64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Host,
    Guest,
}

impl Role {
    fn other(self) -> Role {
        match self {
            Role::Host => Role::Guest,
            Role::Guest => Role::Host,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RoomError {
    /// Unknown or already expired room id.
    NotFound,
    /// Someone already joined this single-use room.
    Taken,
    /// Token doesn't match.
    Forbidden,
    /// The registry is at capacity.
    Full,
}

impl RoomError {
    pub fn code(self) -> &'static str {
        match self {
            RoomError::NotFound => "room-not-found",
            RoomError::Taken => "room-taken",
            RoomError::Forbidden => "forbidden",
            RoomError::Full => "server-full",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            RoomError::NotFound => "This code has expired or was never valid. Scan a fresh QR code.",
            RoomError::Taken => "Another device already used this code. Scan a fresh QR code.",
            RoomError::Forbidden => "Not allowed to rejoin this room.",
            RoomError::Full => "The server is busy. Try again in a minute.",
        }
    }
}

#[derive(Debug)]
struct Slot<T> {
    token: String,
    conn: Option<(ConnId, T)>,
}

#[derive(Debug)]
struct Room<T> {
    host: Slot<T>,
    guest: Option<Slot<T>>,
    expires_at: Instant,
}

impl<T> Room<T> {
    fn slot(&self, role: Role) -> Option<&Slot<T>> {
        match role {
            Role::Host => Some(&self.host),
            Role::Guest => self.guest.as_ref(),
        }
    }

    fn slot_mut(&mut self, role: Role) -> Option<&mut Slot<T>> {
        match role {
            Role::Host => Some(&mut self.host),
            Role::Guest => self.guest.as_mut(),
        }
    }

    fn peer(&self, role: Role) -> Option<&T> {
        self.slot(role.other())?.conn.as_ref().map(|(_, peer)| peer)
    }

    fn anyone_connected(&self) -> bool {
        self.host.conn.is_some() || self.guest.as_ref().is_some_and(|g| g.conn.is_some())
    }
}

/// Outcome of a successful reconnect.
#[derive(Debug)]
pub struct Reconnected<T> {
    pub role: Role,
    /// The other side, if connected; it should be told we're back.
    pub peer: Option<T>,
    /// A stale connection that held this role and should be closed.
    pub replaced: Option<T>,
}

/// `T` is the handle used to message a connection (an mpsc sender in production).
#[derive(Debug)]
pub struct Registry<T> {
    rooms: HashMap<String, Room<T>>,
    ttl: Duration,
    max_rooms: usize,
}

impl<T: Clone> Registry<T> {
    pub fn new(ttl: Duration, max_rooms: usize) -> Self {
        Self {
            rooms: HashMap::new(),
            ttl,
            max_rooms,
        }
    }

    pub fn len(&self) -> usize {
        self.rooms.len()
    }

    pub fn is_empty(&self) -> bool {
        self.rooms.is_empty()
    }

    /// Open a new room hosted by `conn`. Returns `(room_id, host_token)`.
    pub fn create(&mut self, conn: ConnId, handle: T, now: Instant) -> Result<(String, String), RoomError> {
        if self.rooms.len() >= self.max_rooms {
            self.sweep(now);
            if self.rooms.len() >= self.max_rooms {
                return Err(RoomError::Full);
            }
        }
        let id = random_hex::<16>();
        let token = random_hex::<16>();
        let room = Room {
            host: Slot {
                token: token.clone(),
                conn: Some((conn, handle)),
            },
            guest: None,
            expires_at: now + self.ttl,
        };
        self.rooms.insert(id.clone(), room);
        Ok((id, token))
    }

    /// First (and only) guest joins. Returns `(guest_token, host handle if connected)`.
    pub fn join(
        &mut self,
        room_id: &str,
        conn: ConnId,
        handle: T,
        now: Instant,
    ) -> Result<(String, Option<T>), RoomError> {
        let ttl = self.ttl;
        let room = self.live_room(room_id, now)?;
        if room.guest.is_some() {
            return Err(RoomError::Taken);
        }
        let token = random_hex::<16>();
        room.guest = Some(Slot {
            token: token.clone(),
            conn: Some((conn, handle)),
        });
        room.expires_at = now + ttl;
        Ok((token, room.peer(Role::Guest).cloned()))
    }

    /// Either side returns with its token after its connection dropped.
    pub fn reconnect(
        &mut self,
        room_id: &str,
        token: &str,
        conn: ConnId,
        handle: T,
        now: Instant,
    ) -> Result<Reconnected<T>, RoomError> {
        let ttl = self.ttl;
        let room = self.live_room(room_id, now)?;
        let role = if ct_eq(&room.host.token, token) {
            Role::Host
        } else if room.guest.as_ref().is_some_and(|g| ct_eq(&g.token, token)) {
            Role::Guest
        } else {
            return Err(RoomError::Forbidden);
        };
        let slot = room.slot_mut(role).expect("role was matched above");
        let replaced = slot.conn.replace((conn, handle)).map(|(_, old)| old);
        room.expires_at = now + ttl;
        Ok(Reconnected {
            role,
            peer: room.peer(role).cloned(),
            replaced,
        })
    }

    /// The other side of `conn`'s room, for relaying a signal. Refreshes the room's expiry.
    pub fn peer_of(&mut self, room_id: &str, role: Role, conn: ConnId, now: Instant) -> Option<T> {
        let ttl = self.ttl;
        let room = self.rooms.get_mut(room_id)?;
        let (owner, _) = room.slot(role)?.conn.as_ref()?;
        if *owner != conn {
            return None; // a replaced, stale connection
        }
        room.expires_at = now + ttl;
        room.peer(role).cloned()
    }

    /// `conn` disconnected. Returns the peer to notify, if this connection still held the role.
    pub fn leave(&mut self, room_id: &str, role: Role, conn: ConnId, now: Instant) -> Option<T> {
        let ttl = self.ttl;
        let room = self.rooms.get_mut(room_id)?;
        let slot = room.slot_mut(role)?;
        if slot.conn.as_ref().map(|(c, _)| *c) != Some(conn) {
            return None;
        }
        slot.conn = None;
        if room.guest.is_some() {
            // Give a paired room a full TTL from the last disconnect to re-pair.
            room.expires_at = room.expires_at.max(now + ttl);
        }
        room.peer(role).cloned()
    }

    /// Drop expired rooms. Returns handles of hosts still waiting in rooms that
    /// were never joined, so they can be told their QR code has expired.
    ///
    /// A paired room lives on while either side is connected (its expiry is
    /// refreshed by activity), so a long transfer can always re-pair after a drop.
    pub fn sweep(&mut self, now: Instant) -> Vec<T> {
        let mut expired_hosts = Vec::new();
        self.rooms.retain(|_, room| {
            if now < room.expires_at {
                return true;
            }
            if room.guest.is_none() {
                if let Some((_, host)) = room.host.conn.take() {
                    expired_hosts.push(host);
                }
                return false;
            }
            room.anyone_connected()
        });
        expired_hosts
    }

    fn live_room(&mut self, room_id: &str, now: Instant) -> Result<&mut Room<T>, RoomError> {
        match self.rooms.get_mut(room_id) {
            Some(room) if now < room.expires_at || (room.guest.is_some() && room.anyone_connected()) => Ok(room),
            _ => Err(RoomError::NotFound),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TTL: Duration = Duration::from_secs(600);

    fn registry() -> Registry<&'static str> {
        Registry::new(TTL, 100)
    }

    #[test]
    fn create_issues_random_128_bit_ids() {
        let mut reg = registry();
        let now = Instant::now();
        let (a, ta) = reg.create(1, "h1", now).unwrap();
        let (b, _) = reg.create(2, "h2", now).unwrap();
        assert_eq!(a.len(), 32);
        assert_eq!(ta.len(), 32);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
        assert_eq!(reg.len(), 2);
    }

    #[test]
    fn join_pairs_once_and_returns_host() {
        let mut reg = registry();
        let now = Instant::now();
        let (id, _) = reg.create(1, "host", now).unwrap();
        let (token, host) = reg.join(&id, 2, "guest", now).unwrap();
        assert_eq!(token.len(), 32);
        assert_eq!(host, Some("host"));
        assert_eq!(reg.join(&id, 3, "intruder", now).unwrap_err(), RoomError::Taken);
    }

    #[test]
    fn join_unknown_room_fails() {
        let mut reg = registry();
        assert_eq!(
            reg.join("nope", 1, "g", Instant::now()).unwrap_err(),
            RoomError::NotFound
        );
    }

    #[test]
    fn unjoined_room_expires_and_reports_host() {
        let mut reg = registry();
        let now = Instant::now();
        let (id, _) = reg.create(1, "host", now).unwrap();
        assert!(reg.sweep(now + TTL - Duration::from_secs(1)).is_empty());
        assert_eq!(reg.join(&id, 2, "g", now + TTL).unwrap_err(), RoomError::NotFound);
        assert_eq!(reg.sweep(now + TTL), vec!["host"]);
        assert!(reg.is_empty());
    }

    #[test]
    fn paired_room_survives_while_connected_and_expires_when_abandoned() {
        let mut reg = registry();
        let t0 = Instant::now();
        let (id, _) = reg.create(1, "host", t0).unwrap();
        reg.join(&id, 2, "guest", t0).unwrap();
        let later = t0 + TTL * 3;
        assert!(reg.sweep(later).is_empty());
        assert_eq!(reg.len(), 1, "connected peers keep a paired room alive");
        reg.leave(&id, Role::Host, 1, later);
        reg.leave(&id, Role::Guest, 2, later);
        reg.sweep(later + TTL - Duration::from_secs(1));
        assert_eq!(reg.len(), 1, "both gone, but within the grace period");
        reg.sweep(later + TTL);
        assert!(reg.is_empty());
    }

    #[test]
    fn guest_reconnects_with_token_and_replaces_stale_connection() {
        let mut reg = registry();
        let now = Instant::now();
        let (id, _) = reg.create(1, "host", now).unwrap();
        let (token, _) = reg.join(&id, 2, "guest-old", now).unwrap();
        let r = reg.reconnect(&id, &token, 3, "guest-new", now).unwrap();
        assert_eq!(r.role, Role::Guest);
        assert_eq!(r.peer, Some("host"));
        assert_eq!(r.replaced, Some("guest-old"));
        // The stale connection's late disconnect must not evict the new one.
        assert_eq!(reg.leave(&id, Role::Guest, 2, now), None);
        assert_eq!(reg.peer_of(&id, Role::Host, 1, now), Some("guest-new"));
        // ...and it can no longer relay.
        assert_eq!(reg.peer_of(&id, Role::Guest, 2, now), None);
    }

    #[test]
    fn host_reconnects_with_its_token() {
        let mut reg = registry();
        let now = Instant::now();
        let (id, host_token) = reg.create(1, "host", now).unwrap();
        reg.join(&id, 2, "guest", now).unwrap();
        assert_eq!(reg.leave(&id, Role::Host, 1, now), Some("guest"));
        let r = reg.reconnect(&id, &host_token, 4, "host2", now).unwrap();
        assert_eq!(r.role, Role::Host);
        assert_eq!(r.peer, Some("guest"));
        assert_eq!(r.replaced, None);
    }

    #[test]
    fn reconnect_with_wrong_token_is_forbidden() {
        let mut reg = registry();
        let now = Instant::now();
        let (id, _) = reg.create(1, "host", now).unwrap();
        reg.join(&id, 2, "guest", now).unwrap();
        let bad = "0".repeat(32);
        assert_eq!(reg.reconnect(&id, &bad, 3, "x", now).unwrap_err(), RoomError::Forbidden);
        assert_eq!(reg.reconnect(&id, "", 3, "x", now).unwrap_err(), RoomError::Forbidden);
    }

    #[test]
    fn peer_of_relays_between_the_pair_only() {
        let mut reg = registry();
        let now = Instant::now();
        let (id, _) = reg.create(1, "host", now).unwrap();
        assert_eq!(reg.peer_of(&id, Role::Host, 1, now), None, "no guest yet");
        reg.join(&id, 2, "guest", now).unwrap();
        assert_eq!(reg.peer_of(&id, Role::Host, 1, now), Some("guest"));
        assert_eq!(reg.peer_of(&id, Role::Guest, 2, now), Some("host"));
        assert_eq!(reg.peer_of(&id, Role::Host, 99, now), None, "wrong connection");
    }

    #[test]
    fn activity_extends_a_paired_room() {
        let mut reg = registry();
        let t0 = Instant::now();
        let (id, _) = reg.create(1, "host", t0).unwrap();
        let (token, _) = reg.join(&id, 2, "guest", t0).unwrap();
        let t1 = t0 + TTL - Duration::from_secs(1);
        reg.peer_of(&id, Role::Guest, 2, t1);
        reg.leave(&id, Role::Guest, 2, t1);
        reg.leave(&id, Role::Host, 1, t1);
        // Past the original expiry, but activity at t1 extended it.
        assert!(reg
            .reconnect(&id, &token, 5, "guest2", t0 + TTL + Duration::from_secs(10))
            .is_ok());
    }

    #[test]
    fn capacity_is_enforced_after_sweeping() {
        let mut reg: Registry<&str> = Registry::new(TTL, 2);
        let now = Instant::now();
        reg.create(1, "a", now).unwrap();
        reg.create(2, "b", now).unwrap();
        assert_eq!(reg.create(3, "c", now).unwrap_err(), RoomError::Full);
        // Once the old rooms expire, capacity frees up.
        assert!(reg.create(3, "c", now + TTL).is_ok());
        assert_eq!(reg.len(), 1);
    }
}
