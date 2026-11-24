//! QRdrop signaling server.
//!
//! Introduces a PC and a phone to each other so their browsers can open a
//! direct WebRTC connection. File bytes never pass through here; the server
//! only relays small SDP/ICE messages and keeps rooms in memory.

pub mod ids;
pub mod limits;
pub mod messages;
pub mod rooms;
pub mod ws;

use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use axum::extract::{ConnectInfo, Request, State, WebSocketUpgrade};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{json, Value};
use tower_http::compression::CompressionLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::set_header::SetResponseHeaderLayer;

use crate::limits::IpLimits;
use crate::messages::ServerMsg;
use crate::rooms::Registry;
use crate::ws::{Outgoing, PeerTx};

#[derive(Debug, Clone)]
pub struct Config {
    pub addr: SocketAddr,
    /// Built web app to serve (with SPA fallback). `None` serves only the API.
    pub static_dir: Option<PathBuf>,
    /// `RTCIceServer[]` handed to browsers. Defaults to one public STUN server.
    pub ice_servers: Value,
    /// Origin to put in QR codes when the PC uses a name the phone can't reach (e.g. localhost).
    pub public_origin: Option<String>,
    pub room_ttl: Duration,
    pub max_rooms: usize,
    /// If non-empty, WebSocket connections must come from one of these origins
    /// (e.g. "https://qrdrop.example"), so other sites can't use this server.
    pub allowed_origins: Vec<String>,
    /// Behind a reverse proxy: take the client address from X-Forwarded-For.
    pub trust_proxy: bool,
    pub max_connections_per_ip: u32,
    pub max_rooms_per_ip_per_minute: usize,
    /// Send Strict-Transport-Security (only when served over HTTPS).
    pub hsts: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            addr: SocketAddr::from(([0, 0, 0, 0], 8787)),
            static_dir: None,
            ice_servers: json!([{ "urls": "stun:stun.l.google.com:19302" }]),
            public_origin: None,
            room_ttl: Duration::from_secs(600),
            max_rooms: 10_000,
            allowed_origins: Vec::new(),
            trust_proxy: false,
            max_connections_per_ip: 32,
            max_rooms_per_ip_per_minute: 30,
            hsts: false,
        }
    }
}

impl Config {
    /// Read `QRDROP_*` environment variables over the defaults.
    pub fn from_env() -> Result<Self, String> {
        let mut config = Config::default();
        let var = |name: &str| std::env::var(name).ok().filter(|v| !v.trim().is_empty());
        if let Some(addr) = var("QRDROP_ADDR") {
            config.addr = addr.parse().map_err(|e| format!("QRDROP_ADDR: {e}"))?;
        } else if let Some(port) = var("PORT") {
            let port: u16 = port.parse().map_err(|e| format!("PORT: {e}"))?;
            config.addr.set_port(port);
        }
        config.static_dir = var("QRDROP_STATIC_DIR").map(PathBuf::from);
        if let Some(ice) = var("QRDROP_ICE_SERVERS") {
            let value: Value = serde_json::from_str(&ice).map_err(|e| format!("QRDROP_ICE_SERVERS: {e}"))?;
            if !value.is_array() {
                return Err("QRDROP_ICE_SERVERS must be a JSON array".into());
            }
            config.ice_servers = value;
        }
        config.public_origin = var("QRDROP_PUBLIC_ORIGIN").map(|o| o.trim_end_matches('/').to_owned());
        if let Some(origins) = var("QRDROP_ALLOWED_ORIGINS") {
            config.allowed_origins = origins
                .split(',')
                .map(|o| o.trim().trim_end_matches('/').to_owned())
                .filter(|o| !o.is_empty())
                .collect();
        }
        let flag = |name: &str| var(name).is_some_and(|v| matches!(v.as_str(), "1" | "true" | "yes"));
        config.trust_proxy = flag("QRDROP_TRUST_PROXY");
        config.hsts = flag("QRDROP_HSTS");
        if let Some(n) = var("QRDROP_MAX_CONNECTIONS_PER_IP") {
            config.max_connections_per_ip = n.parse().map_err(|e| format!("QRDROP_MAX_CONNECTIONS_PER_IP: {e}"))?;
        }
        if let Some(n) = var("QRDROP_ROOMS_PER_IP_PER_MINUTE") {
            config.max_rooms_per_ip_per_minute =
                n.parse().map_err(|e| format!("QRDROP_ROOMS_PER_IP_PER_MINUTE: {e}"))?;
        }
        if let Some(ttl) = var("QRDROP_ROOM_TTL_SECS") {
            config.room_ttl = Duration::from_secs(ttl.parse().map_err(|e| format!("QRDROP_ROOM_TTL_SECS: {e}"))?);
        }
        Ok(config)
    }
}

#[derive(Clone)]
pub struct AppState {
    inner: Arc<Mutex<Registry<PeerTx>>>,
    limits: Arc<Mutex<IpLimits>>,
    pub config: Arc<Config>,
}

impl AppState {
    pub fn new(config: Config) -> Self {
        let registry = Registry::new(config.room_ttl, config.max_rooms);
        let limits = IpLimits::new(config.max_connections_per_ip, config.max_rooms_per_ip_per_minute);
        Self {
            inner: Arc::new(Mutex::new(registry)),
            limits: Arc::new(Mutex::new(limits)),
            config: Arc::new(config),
        }
    }

    /// Never held across an `.await`.
    pub(crate) fn registry(&self) -> MutexGuard<'_, Registry<PeerTx>> {
        // A panic while holding the lock leaves only bookkeeping behind; keep serving.
        self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) fn limits(&self) -> MutexGuard<'_, IpLimits> {
        self.limits.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn room_count(&self) -> usize {
        self.registry().len()
    }

    /// Remove expired rooms and tell waiting hosts their code expired.
    pub fn sweep(&self) {
        let now = Instant::now();
        self.limits().sweep(now);
        let expired = self.registry().sweep(now);
        for host in expired {
            let _ = host.try_send(Outgoing::Msg(ServerMsg::Expired));
            let _ = host.try_send(Outgoing::Close("room expired"));
        }
    }
}

/// Periodically sweep expired rooms for as long as the state is alive.
pub fn spawn_sweeper(state: AppState, every: Duration) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(every);
        loop {
            tick.tick().await;
            state.sweep();
        }
    })
}

/// The client's address: the socket peer, or (behind a trusted proxy) the first
/// X-Forwarded-For entry, which the proxy sets to the address it saw.
fn client_ip(peer: SocketAddr, headers: &HeaderMap, trust_proxy: bool) -> IpAddr {
    if trust_proxy {
        let forwarded = headers
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(',').next())
            .and_then(|v| v.trim().parse::<IpAddr>().ok());
        if let Some(ip) = forwarded {
            return ip;
        }
    }
    peer.ip()
}

async fn ws_upgrade(
    upgrade: WebSocketUpgrade,
    State(state): State<AppState>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let allowed = &state.config.allowed_origins;
    if !allowed.is_empty() {
        let origin = headers.get(header::ORIGIN).and_then(|o| o.to_str().ok()).unwrap_or("");
        if !allowed.iter().any(|a| a == origin) {
            return (StatusCode::FORBIDDEN, "origin not allowed").into_response();
        }
    }
    let ip = client_ip(peer, &headers, state.config.trust_proxy);
    if !state.limits().try_connect(ip) {
        return (StatusCode::TOO_MANY_REQUESTS, "too many connections").into_response();
    }
    let permit = ConnectionPermit {
        state: state.clone(),
        ip,
    };
    upgrade
        .max_message_size(ws::MAX_MESSAGE_BYTES)
        .max_frame_size(ws::MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| async move {
            ws::serve(socket, state, ip).await;
            drop(permit);
        })
}

/// Releases the per-IP connection slot when the connection ends (however it ends).
struct ConnectionPermit {
    state: AppState,
    ip: IpAddr,
}

impl Drop for ConnectionPermit {
    fn drop(&mut self) {
        self.state.limits().disconnect(self.ip);
    }
}

async fn client_config(State(state): State<AppState>, headers: HeaderMap) -> impl IntoResponse {
    let host = headers.get(header::HOST).and_then(|h| h.to_str().ok()).unwrap_or("");
    let public_origin = state.config.public_origin.clone().or_else(|| lan_origin_for(host));
    let body = json!({
        "iceServers": state.config.ice_servers,
        "publicOrigin": public_origin,
        "roomTtlMs": state.config.room_ttl.as_millis() as u64,
    });
    ([(header::CACHE_CONTROL, "no-store")], Json(body))
}

/// When the PC opened the page as `localhost`, the QR code must carry an
/// address the phone can reach: this machine's LAN IP, same port.
fn lan_origin_for(host: &str) -> Option<String> {
    let (name, port) = match host.rsplit_once(':') {
        Some((name, port)) if !name.ends_with(']') || name.starts_with('[') => (name, Some(port)),
        _ => (host, None),
    };
    let loopback = matches!(name, "localhost" | "127.0.0.1" | "[::1]") || name.ends_with(".localhost");
    if !loopback {
        return None;
    }
    let ip = lan_ipv4()?;
    Some(match port {
        Some(port) => format!("http://{ip}:{port}"),
        None => format!("http://{ip}"),
    })
}

/// The IPv4 address this machine would use to reach the internet, i.e. its LAN
/// address. Connecting a UDP socket sends nothing; it only picks a route.
pub fn lan_ipv4() -> Option<std::net::Ipv4Addr> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("192.0.2.1:9").ok()?; // TEST-NET-1: never actually contacted
    match socket.local_addr().ok()?.ip() {
        std::net::IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() => Some(ip),
        _ => None,
    }
}

/// Content-Security-Policy for the app: only our own code, no framing, no plugins.
/// `'unsafe-inline'` styles are needed for React's style attributes; `ws:`/`wss:`
/// for the signaling socket (older Safari doesn't treat 'self' as covering it).
const CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss:; worker-src 'self'; \
frame-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

async fn security_headers(req: Request, next: Next, hsts: bool) -> Response {
    let path = req.uri().path().to_owned();
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(CSP));
    h.insert(
        "permissions-policy",
        HeaderValue::from_static("camera=(self), microphone=(), geolocation=()"),
    );
    h.insert("cross-origin-opener-policy", HeaderValue::from_static("same-origin"));
    if hsts {
        h.insert(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static("max-age=31536000"),
        );
    }
    // Pairing links are private, and the lab is a tool: keep both out of search engines.
    if path.starts_with("/r/") || path == "/lab" {
        h.insert("x-robots-tag", HeaderValue::from_static("noindex, nofollow"));
    }
    // Hashed build assets never change; everything else (the page, the download
    // service worker, the API) must always be revalidated.
    if !h.contains_key(header::CACHE_CONTROL) {
        let policy = if path.starts_with("/assets/") {
            "public, max-age=31536000, immutable"
        } else {
            "no-cache"
        };
        h.insert(header::CACHE_CONTROL, HeaderValue::from_static(policy));
    }
    res
}

pub fn router(state: AppState) -> Router {
    let mut app = Router::new()
        .route("/ws", get(ws_upgrade))
        .route("/api/config", get(client_config))
        .route("/healthz", get(|| async { "ok" }));

    if let Some(dir) = &state.config.static_dir {
        // Unknown paths (e.g. /r/<room>) get the SPA's index.html.
        let index = ServeFile::new(dir.join("index.html"));
        app = app.fallback_service(ServeDir::new(dir).fallback(index));
    }

    let hsts = state.config.hsts;
    app.with_state(state)
        .layer(middleware::from_fn(move |req, next| security_headers(req, next, hsts)))
        .layer(CompressionLayer::new())
        // Room ids live in the URL path; never leak them via Referer.
        .layer(SetResponseHeaderLayer::overriding(
            header::REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::X_FRAME_OPTIONS,
            HeaderValue::from_static("DENY"),
        ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lan_origin_only_replaces_loopback_hosts() {
        assert_eq!(lan_origin_for("192.168.1.5:8787"), None);
        assert_eq!(lan_origin_for("qrdrop.example.com"), None);
        if let Some(ip) = lan_ipv4() {
            assert_eq!(lan_origin_for("localhost:8787"), Some(format!("http://{ip}:8787")));
            assert_eq!(lan_origin_for("127.0.0.1:5173"), Some(format!("http://{ip}:5173")));
            assert_eq!(lan_origin_for("localhost"), Some(format!("http://{ip}")));
        }
    }
}
