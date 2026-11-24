//! End-to-end tests against a real server on an ephemeral port.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use qrdrop_server::{router, AppState, Config};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::{connect_async, tungstenite::Message, MaybeTlsStream, WebSocketStream};

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

async fn start(config: Config) -> (String, AppState) {
    let state = AppState::new(config);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = router(state.clone());
    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .await
        .unwrap()
    });
    (format!("127.0.0.1:{}", addr.port()), state)
}

async fn connect(addr: &str) -> Ws {
    connect_async(format!("ws://{addr}/ws")).await.unwrap().0
}

async fn send(ws: &mut Ws, value: Value) {
    ws.send(Message::Text(value.to_string().into())).await.unwrap();
}

async fn recv(ws: &mut Ws) -> Value {
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(3), ws.next())
            .await
            .expect("timed out waiting for a message")
            .expect("stream ended")
            .expect("websocket error");
        match frame {
            Message::Text(text) => return serde_json::from_str(&text).unwrap(),
            Message::Close(frame) => return json!({"type": "__closed", "reason": frame.map(|f| f.reason.to_string())}),
            _ => continue,
        }
    }
}

/// Host creates a room, guest joins. Returns (host, guest, room_id, host_token, guest_token).
async fn pair(addr: &str) -> (Ws, Ws, String, String, String) {
    let mut host = connect(addr).await;
    send(&mut host, json!({"type": "create"})).await;
    let created = recv(&mut host).await;
    assert_eq!(created["type"], "created");
    let room = created["roomId"].as_str().unwrap().to_owned();
    let host_token = created["token"].as_str().unwrap().to_owned();
    assert_eq!(created["ttlMs"], 600_000);

    let mut guest = connect(addr).await;
    send(&mut guest, json!({"type": "join", "roomId": room})).await;
    let joined = recv(&mut guest).await;
    assert_eq!(joined["type"], "joined");
    let guest_token = joined["token"].as_str().unwrap().to_owned();
    assert_eq!(recv(&mut host).await, json!({"type": "peer-joined", "newDevice": true}));
    (host, guest, room, host_token, guest_token)
}

#[tokio::test]
async fn pairs_and_relays_signals_both_ways() {
    let (addr, _) = start(Config::default()).await;
    let (mut host, mut guest, ..) = pair(&addr).await;

    let offer = json!({"kind": "offer", "sid": "s1", "sdp": "v=0\r\n..."});
    send(&mut host, json!({"type": "signal", "data": offer})).await;
    assert_eq!(recv(&mut guest).await, json!({"type": "signal", "data": offer}));

    let answer = json!({"kind": "answer", "sid": "s1", "sdp": "v=0"});
    send(&mut guest, json!({"type": "signal", "data": answer})).await;
    assert_eq!(recv(&mut host).await, json!({"type": "signal", "data": answer}));
}

#[tokio::test]
async fn rooms_are_single_use() {
    let (addr, _) = start(Config::default()).await;
    let (_host, _guest, room, ..) = pair(&addr).await;
    let mut intruder = connect(&addr).await;
    send(&mut intruder, json!({"type": "join", "roomId": room})).await;
    assert_eq!(recv(&mut intruder).await["code"], "room-taken");
}

#[tokio::test]
async fn unknown_room_and_bad_messages_get_errors() {
    let (addr, _) = start(Config::default()).await;
    let mut ws = connect(&addr).await;
    send(&mut ws, json!({"type": "join", "roomId": "0".repeat(32)})).await;
    assert_eq!(recv(&mut ws).await["code"], "room-not-found");
    send(&mut ws, json!({"type": "what"})).await;
    assert_eq!(recv(&mut ws).await["code"], "bad-message");
    send(&mut ws, json!({"type": "signal", "data": {}})).await;
    assert_eq!(recv(&mut ws).await["code"], "not-in-room");
}

#[tokio::test]
async fn guest_disconnect_notifies_host_and_guest_can_reconnect() {
    let (addr, _) = start(Config::default()).await;
    let (mut host, guest, room, _, guest_token) = pair(&addr).await;
    drop(guest);
    assert_eq!(recv(&mut host).await["type"], "peer-left");

    let mut guest = connect(&addr).await;
    send(
        &mut guest,
        json!({"type": "reconnect", "roomId": room, "token": guest_token}),
    )
    .await;
    assert_eq!(
        recv(&mut guest).await,
        json!({"type": "reconnected", "role": "guest", "peerPresent": true, "paired": true})
    );
    assert_eq!(recv(&mut host).await["type"], "peer-joined");

    send(&mut guest, json!({"type": "signal", "data": {"kind": "restart"}})).await;
    assert_eq!(recv(&mut host).await["data"]["kind"], "restart");
}

#[tokio::test]
async fn reconnect_replaces_a_stale_connection() {
    let (addr, _) = start(Config::default()).await;
    let (mut host, mut old_guest, room, _, guest_token) = pair(&addr).await;

    // The phone comes back before the server noticed the old socket died.
    let mut guest = connect(&addr).await;
    send(
        &mut guest,
        json!({"type": "reconnect", "roomId": room, "token": guest_token}),
    )
    .await;
    assert_eq!(recv(&mut guest).await["type"], "reconnected");
    assert_eq!(recv(&mut old_guest).await["type"], "__closed");
    assert_eq!(recv(&mut host).await["type"], "peer-joined");

    // Signals now reach the new connection.
    send(&mut host, json!({"type": "signal", "data": {"n": 1}})).await;
    assert_eq!(recv(&mut guest).await["data"]["n"], 1);
}

#[tokio::test]
async fn host_can_reconnect_and_wrong_token_is_refused() {
    let (addr, _) = start(Config::default()).await;
    let (host, mut guest, room, host_token, _) = pair(&addr).await;
    drop(host);
    assert_eq!(recv(&mut guest).await["type"], "peer-left");

    let mut thief = connect(&addr).await;
    send(
        &mut thief,
        json!({"type": "reconnect", "roomId": room, "token": "f".repeat(32)}),
    )
    .await;
    assert_eq!(recv(&mut thief).await["code"], "forbidden");

    let mut host = connect(&addr).await;
    send(
        &mut host,
        json!({"type": "reconnect", "roomId": room, "token": host_token}),
    )
    .await;
    assert_eq!(
        recv(&mut host).await,
        json!({"type": "reconnected", "role": "host", "peerPresent": true, "paired": true})
    );
    assert_eq!(recv(&mut guest).await["type"], "peer-joined");
}

#[tokio::test]
async fn unjoined_rooms_expire_and_the_host_is_told() {
    let config = Config {
        room_ttl: Duration::from_millis(200),
        ..Config::default()
    };
    let (addr, state) = start(config).await;
    let mut host = connect(&addr).await;
    send(&mut host, json!({"type": "create"})).await;
    let room = recv(&mut host).await["roomId"].as_str().unwrap().to_owned();
    tokio::time::sleep(Duration::from_millis(250)).await;
    state.sweep();
    assert_eq!(recv(&mut host).await["type"], "expired");
    assert_eq!(state.room_count(), 0);

    let mut guest = connect(&addr).await;
    send(&mut guest, json!({"type": "join", "roomId": room})).await;
    assert_eq!(recv(&mut guest).await["code"], "room-not-found");
}

#[tokio::test]
async fn a_connection_can_only_hold_one_room() {
    let (addr, _) = start(Config::default()).await;
    let mut host = connect(&addr).await;
    send(&mut host, json!({"type": "create"})).await;
    recv(&mut host).await;
    send(&mut host, json!({"type": "create"})).await;
    assert_eq!(recv(&mut host).await["code"], "already-in-room");
}

#[tokio::test]
async fn oversized_messages_close_the_connection() {
    let (addr, _) = start(Config::default()).await;
    let mut ws = connect(&addr).await;
    let huge = "x".repeat(200 * 1024);
    let _ = ws
        .send(Message::Text(
            json!({"type": "signal", "data": huge}).to_string().into(),
        ))
        .await;
    let next = tokio::time::timeout(Duration::from_secs(3), ws.next()).await.unwrap();
    assert!(
        matches!(next, None | Some(Err(_)) | Some(Ok(Message::Close(_)))),
        "{next:?}"
    );
}

#[tokio::test]
async fn floods_are_rate_limited() {
    let (addr, _) = start(Config::default()).await;
    let mut ws = connect(&addr).await;
    for _ in 0..300 {
        if ws.send(Message::Text(r#"{"type":"nope"}"#.into())).await.is_err() {
            break;
        }
    }
    let mut closed = false;
    while let Ok(Some(frame)) = tokio::time::timeout(Duration::from_secs(3), ws.next()).await {
        if matches!(frame, Ok(Message::Close(_)) | Err(_)) {
            closed = true;
            break;
        }
    }
    assert!(closed, "server should close a flooding connection");
}

#[tokio::test]
async fn serves_client_config_and_health() {
    let config = Config {
        ice_servers: json!([]),
        public_origin: Some("http://192.168.1.20:8787".into()),
        ..Config::default()
    };
    let (addr, _) = start(config).await;
    let body = http_get(&addr, "/api/config").await;
    assert!(body.contains("no-store"), "{body}");
    assert!(body.contains("no-referrer"), "{body}");
    let json_start = body.find("\r\n\r\n").unwrap() + 4;
    let config: Value = serde_json::from_str(&body[json_start..]).unwrap();
    assert_eq!(
        config,
        json!({"iceServers": [], "publicOrigin": "http://192.168.1.20:8787", "roomTtlMs": 600_000})
    );
    assert!(http_get(&addr, "/healthz").await.ends_with("ok"));
}

#[tokio::test]
async fn serves_the_spa_with_fallback_to_index() {
    let dir = std::env::temp_dir().join(format!("qrdrop-static-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("assets")).unwrap();
    std::fs::write(dir.join("index.html"), "<!doctype html>INDEX").unwrap();
    std::fs::write(dir.join("assets/app.js"), "console.log(1)").unwrap();
    let (addr, _) = start(Config {
        static_dir: Some(dir.clone()),
        ..Config::default()
    })
    .await;
    assert!(http_get(&addr, "/").await.ends_with("INDEX"));
    assert!(http_get(&addr, "/r/0123456789abcdef").await.ends_with("INDEX"));
    assert!(http_get(&addr, "/assets/app.js").await.ends_with("console.log(1)"));
    std::fs::remove_dir_all(dir).unwrap();
}

/// Minimal HTTP/1.1 GET returning the raw response (headers + body).
async fn http_get(addr: &str, path: &str) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stream = TcpStream::connect(addr).await.unwrap();
    let request = format!("GET {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut out = String::new();
    stream.read_to_string(&mut out).await.unwrap();
    out
}

#[tokio::test]
async fn reopened_room_lets_a_rescanning_phone_take_over() {
    let (addr, _) = start(Config::default()).await;
    let (mut host, mut old_phone, room, _, old_token) = pair(&addr).await;

    send(&mut host, json!({"type": "reopen"})).await;
    assert_eq!(recv(&mut host).await, json!({"type": "reopened"}));

    let mut new_phone = connect(&addr).await;
    send(&mut new_phone, json!({"type": "join", "roomId": room})).await;
    assert_eq!(recv(&mut new_phone).await["type"], "joined");
    assert_eq!(recv(&mut host).await, json!({"type": "peer-joined", "newDevice": true}));
    assert_eq!(recv(&mut old_phone).await["type"], "__closed");

    // The replaced phone can't come back with its old token.
    let mut again = connect(&addr).await;
    send(
        &mut again,
        json!({"type": "reconnect", "roomId": room, "token": old_token}),
    )
    .await;
    assert_eq!(recv(&mut again).await["code"], "forbidden");

    // Signals flow to the new phone.
    send(&mut host, json!({"type": "signal", "data": {"n": 7}})).await;
    assert_eq!(recv(&mut new_phone).await["data"]["n"], 7);
}

#[tokio::test]
async fn only_the_host_may_reopen() {
    let (addr, _) = start(Config::default()).await;
    let (_host, mut guest, ..) = pair(&addr).await;
    send(&mut guest, json!({"type": "reopen"})).await;
    assert_eq!(recv(&mut guest).await["code"], "not-host");
}

#[tokio::test]
async fn sends_security_and_cache_headers() {
    let dir = std::env::temp_dir().join(format!("qrdrop-headers-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("assets")).unwrap();
    std::fs::write(dir.join("index.html"), "<!doctype html>INDEX").unwrap();
    std::fs::write(dir.join("assets/app-abc123.js"), "x").unwrap();
    let (addr, _) = start(Config {
        static_dir: Some(dir.clone()),
        hsts: true,
        ..Config::default()
    })
    .await;
    let page = http_get(&addr, "/").await.to_lowercase();
    assert!(page.contains("content-security-policy: default-src 'self'"), "{page}");
    assert!(page.contains("frame-ancestors 'none'"));
    assert!(page.contains("permissions-policy: camera=(self)"));
    assert!(page.contains("strict-transport-security: max-age=31536000"));
    assert!(page.contains("cache-control: no-cache"));
    assert!(!page.contains("x-robots-tag"), "the home page must stay indexable");
    let pairing = http_get(&addr, "/r/0123456789abcdef0123456789abcdef")
        .await
        .to_lowercase();
    assert!(pairing.contains("x-robots-tag: noindex"), "{pairing}");
    let asset = http_get(&addr, "/assets/app-abc123.js").await.to_lowercase();
    assert!(
        asset.contains("cache-control: public, max-age=31536000, immutable"),
        "{asset}"
    );
    std::fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn rejects_websockets_from_other_origins_when_configured() {
    let (addr, _) = start(Config {
        allowed_origins: vec!["https://qrdrop.example".into()],
        ..Config::default()
    })
    .await;
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let mut bad = format!("ws://{addr}/ws").into_client_request().unwrap();
    bad.headers_mut()
        .insert("origin", "https://evil.example".parse().unwrap());
    assert!(connect_async(bad).await.is_err(), "foreign origin must be refused");
    let mut good = format!("ws://{addr}/ws").into_client_request().unwrap();
    good.headers_mut()
        .insert("origin", "https://qrdrop.example".parse().unwrap());
    assert!(connect_async(good).await.is_ok());
}

#[tokio::test]
async fn limits_connections_and_code_creation_per_address() {
    let (addr, _) = start(Config {
        max_connections_per_ip: 2,
        max_rooms_per_ip_per_minute: 2,
        ..Config::default()
    })
    .await;
    let mut a = connect(&addr).await;
    let mut b = connect(&addr).await;
    assert!(
        connect_async(format!("ws://{addr}/ws")).await.is_err(),
        "third connection refused"
    );

    send(&mut a, json!({"type": "create"})).await;
    assert_eq!(recv(&mut a).await["type"], "created");
    send(&mut b, json!({"type": "create"})).await;
    assert_eq!(recv(&mut b).await["type"], "created");
    drop(a);
    // A slot frees up when a connection closes…
    let mut c = loop {
        if let Ok((ws, _)) = connect_async(format!("ws://{addr}/ws")).await {
            break ws;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    // …but this address has used its two codes for the minute.
    send(&mut c, json!({"type": "create"})).await;
    assert_eq!(recv(&mut c).await["code"], "rate-limited");
}
