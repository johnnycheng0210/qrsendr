//! One WebSocket connection: parse client messages, update the registry, relay signals.

use std::net::IpAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use axum::extract::ws::{CloseFrame, Message, Utf8Bytes, WebSocket};
use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;

use crate::messages::{ClientMsg, ServerMsg};
use crate::rooms::{ConnId, Role, RoomError};
use crate::AppState;

/// What a connection's writer task can be asked to do.
#[derive(Debug, Clone)]
pub enum Outgoing {
    Msg(ServerMsg),
    /// Close the socket (e.g. this connection was replaced by a reconnect).
    Close(&'static str),
}

pub type PeerTx = mpsc::Sender<Outgoing>;

/// Max text frame we accept. SDP offers are a few KB; this leaves headroom.
pub const MAX_MESSAGE_BYTES: usize = 64 * 1024;
const OUTBOX_CAPACITY: usize = 64;
const PING_INTERVAL: Duration = Duration::from_secs(15);
/// No frame at all (including pongs) for this long means the peer is gone.
const IDLE_TIMEOUT: Duration = Duration::from_secs(40);
/// Token bucket: sustained messages/second and burst size per connection.
const RATE_PER_SEC: f64 = 20.0;
const RATE_BURST: f64 = 100.0;

static NEXT_CONN_ID: AtomicU64 = AtomicU64::new(1);

struct RateLimiter {
    tokens: f64,
    last: Instant,
}

impl RateLimiter {
    fn new(now: Instant) -> Self {
        Self {
            tokens: RATE_BURST,
            last: now,
        }
    }

    fn allow(&mut self, now: Instant) -> bool {
        let elapsed = now.duration_since(self.last).as_secs_f64();
        self.last = now;
        self.tokens = (self.tokens + elapsed * RATE_PER_SEC).min(RATE_BURST);
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

struct Conn {
    ip: IpAddr,
    id: ConnId,
    tx: PeerTx,
    membership: Option<(String, Role)>,
    state: AppState,
}

impl Conn {
    fn reply(&self, msg: ServerMsg) {
        deliver(&self.tx, msg);
    }

    fn handle(&mut self, msg: ClientMsg) {
        let now = Instant::now();
        match msg {
            ClientMsg::Signal { data } => {
                let Some((room_id, role)) = &self.membership else {
                    return self.reply(ServerMsg::error("not-in-room", "Join a room first."));
                };
                let peer = self.state.registry().peer_of(room_id, *role, self.id, now);
                match peer {
                    Some(peer) => deliver(&peer, ServerMsg::Signal { data }),
                    None => self.reply(ServerMsg::error("peer-absent", "The other device is not connected.")),
                }
            }
            ClientMsg::Reopen => {
                let Some((room_id, Role::Host)) = &self.membership else {
                    return self.reply(ServerMsg::error("not-host", "Only the PC can show its code again."));
                };
                let result = self.state.registry().reopen(room_id, self.id, now);
                match result {
                    Ok(()) => self.reply(ServerMsg::Reopened),
                    Err(err) => self.reply_err(err),
                }
            }
            _ if self.membership.is_some() => {
                self.reply(ServerMsg::error(
                    "already-in-room",
                    "This connection is already in a room.",
                ));
            }
            ClientMsg::Create => {
                if !self.state.limits().allow_create(self.ip, now) {
                    return self.reply(ServerMsg::error(
                        "rate-limited",
                        "Too many codes from this network. Try again in a minute.",
                    ));
                }
                let result = self.state.registry().create(self.id, self.tx.clone(), now);
                match result {
                    Ok((room_id, token)) => {
                        self.membership = Some((room_id.clone(), Role::Host));
                        let ttl_ms = self.state.config.room_ttl.as_millis() as u64;
                        self.reply(ServerMsg::Created { room_id, token, ttl_ms });
                    }
                    Err(err) => self.reply_err(err),
                }
            }
            ClientMsg::Join { room_id } => {
                let result = self.state.registry().join(&room_id, self.id, self.tx.clone(), now);
                match result {
                    Ok(joined) => {
                        self.membership = Some((room_id.clone(), Role::Guest));
                        if let Some(old) = joined.replaced {
                            let _ = old.try_send(Outgoing::Close("another device joined"));
                        }
                        self.reply(ServerMsg::Joined {
                            room_id,
                            token: joined.token,
                        });
                        if let Some(host) = joined.host {
                            deliver(&host, ServerMsg::PeerJoined { new_device: true });
                        }
                    }
                    Err(err) => self.reply_err(err),
                }
            }
            ClientMsg::Reconnect { room_id, token } => {
                let result = self
                    .state
                    .registry()
                    .reconnect(&room_id, &token, self.id, self.tx.clone(), now);
                match result {
                    Ok(r) => {
                        self.membership = Some((room_id, r.role));
                        if let Some(old) = r.replaced {
                            let _ = old.try_send(Outgoing::Close("replaced by a newer connection"));
                        }
                        self.reply(ServerMsg::Reconnected {
                            role: r.role,
                            peer_present: r.peer.is_some(),
                            paired: r.paired,
                        });
                        if let Some(peer) = r.peer {
                            deliver(&peer, ServerMsg::PeerJoined { new_device: false });
                        }
                    }
                    Err(err) => self.reply_err(err),
                }
            }
        }
    }

    fn reply_err(&self, err: RoomError) {
        self.reply(ServerMsg::error(err.code(), err.message()));
    }

    fn leave(&mut self) {
        if let Some((room_id, role)) = self.membership.take() {
            let peer = self.state.registry().leave(&room_id, role, self.id, Instant::now());
            if let Some(peer) = peer {
                deliver(&peer, ServerMsg::PeerLeft);
            }
        }
    }
}

/// Queue a message for a connection. A full outbox means that client stopped
/// reading; dropping a message is better than letting one client stall others.
fn deliver(tx: &PeerTx, msg: ServerMsg) {
    if let Err(mpsc::error::TrySendError::Full(_)) = tx.try_send(Outgoing::Msg(msg)) {
        tracing::warn!("dropping message to a client whose outbox is full");
    }
}

pub async fn serve(socket: WebSocket, state: AppState, ip: IpAddr) {
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::channel::<Outgoing>(OUTBOX_CAPACITY);
    let mut conn = Conn {
        ip,
        id: NEXT_CONN_ID.fetch_add(1, Ordering::Relaxed),
        tx,
        membership: None,
        state,
    };

    let mut writer = tokio::spawn(async move {
        let mut ping = tokio::time::interval(PING_INTERVAL);
        ping.tick().await;
        loop {
            let frame = tokio::select! {
                out = rx.recv() => match out {
                    Some(Outgoing::Msg(msg)) => match serde_json::to_string(&msg) {
                        Ok(text) => Message::Text(text.into()),
                        Err(_) => continue,
                    },
                    Some(Outgoing::Close(reason)) => {
                        let _ = sink
                            .send(Message::Close(Some(CloseFrame { code: 4000, reason: Utf8Bytes::from_static(reason) })))
                            .await;
                        break;
                    }
                    None => break,
                },
                _ = ping.tick() => Message::Ping(Default::default()),
            };
            if sink.send(frame).await.is_err() {
                break;
            }
        }
    });

    let mut limiter = RateLimiter::new(Instant::now());
    loop {
        let frame = match tokio::time::timeout(IDLE_TIMEOUT, stream.next()).await {
            Ok(Some(Ok(frame))) => frame,
            _ => break, // idle, closed, or errored
        };
        match frame {
            Message::Text(text) => {
                if !limiter.allow(Instant::now()) {
                    let _ = conn.tx.try_send(Outgoing::Close("rate limited"));
                    break;
                }
                match serde_json::from_str::<ClientMsg>(&text) {
                    Ok(msg) => conn.handle(msg),
                    Err(_) => conn.reply(ServerMsg::error("bad-message", "Unrecognised message.")),
                }
            }
            Message::Close(_) => break,
            Message::Binary(_) => conn.reply(ServerMsg::error("bad-message", "Binary frames are not supported.")),
            Message::Ping(_) | Message::Pong(_) => {}
        }
        if writer.is_finished() {
            break;
        }
    }

    conn.leave();
    drop(conn);
    // The writer exits once every sender (ours and the registry's) is gone or it was told to close.
    if tokio::time::timeout(Duration::from_secs(1), &mut writer).await.is_err() {
        writer.abort();
    }
}
