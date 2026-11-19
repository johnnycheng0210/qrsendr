//! Signaling wire format: JSON text frames over one WebSocket per device.
//! The server never inspects `signal` payloads (SDP / ICE); it only relays them.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::rooms::Role;

#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum ClientMsg {
    /// PC: open a new room and become its host.
    Create,
    /// Phone: join the room from the QR code.
    Join { room_id: String },
    /// Either side: come back after a dropped connection.
    Reconnect { room_id: String, token: String },
    /// PC: show the QR code again; the next device to join replaces the current one.
    Reopen,
    /// Relay to the other device as-is.
    Signal { data: Value },
}

#[derive(Debug, Serialize, Clone, PartialEq)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum ServerMsg {
    Created {
        room_id: String,
        token: String,
        ttl_ms: u64,
    },
    Joined {
        room_id: String,
        token: String,
    },
    /// `paired`: a guest has joined this room, so its QR code is used up (until reopened).
    Reconnected {
        role: Role,
        peer_present: bool,
        paired: bool,
    },
    /// The other device connected. `new_device`: a fresh join (negotiate from scratch,
    /// drop transfers with the previous device) rather than a reconnect.
    PeerJoined {
        new_device: bool,
    },
    /// The room accepts one new join (answer to `reopen`).
    Reopened,
    /// The other device's signaling connection went away (it may come back).
    PeerLeft,
    Signal {
        data: Value,
    },
    /// The QR code expired before anyone joined.
    Expired,
    Error {
        code: String,
        message: String,
    },
}

impl ServerMsg {
    pub fn error(code: &str, message: &str) -> Self {
        ServerMsg::Error {
            code: code.to_owned(),
            message: message.to_owned(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_client_messages() {
        let cases = [
            (json!({"type": "create"}), ClientMsg::Create),
            (
                json!({"type": "join", "roomId": "abc"}),
                ClientMsg::Join { room_id: "abc".into() },
            ),
            (
                json!({"type": "reconnect", "roomId": "r", "token": "t"}),
                ClientMsg::Reconnect {
                    room_id: "r".into(),
                    token: "t".into(),
                },
            ),
            (
                json!({"type": "signal", "data": {"kind": "offer", "sdp": "v=0"}}),
                ClientMsg::Signal {
                    data: json!({"kind": "offer", "sdp": "v=0"}),
                },
            ),
        ];
        for (input, expected) in cases {
            assert_eq!(serde_json::from_value::<ClientMsg>(input).unwrap(), expected);
        }
    }

    #[test]
    fn rejects_malformed_client_messages() {
        for bad in [
            json!({"type": "nope"}),
            json!({"type": "join"}),
            json!({"type": "join", "roomId": 5}),
            json!([]),
        ] {
            assert!(serde_json::from_value::<ClientMsg>(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn serializes_server_messages_in_camel_case() {
        let msg = ServerMsg::Created {
            room_id: "r".into(),
            token: "t".into(),
            ttl_ms: 5,
        };
        assert_eq!(
            serde_json::to_value(msg).unwrap(),
            json!({"type": "created", "roomId": "r", "token": "t", "ttlMs": 5})
        );
        let msg = ServerMsg::Reconnected {
            role: Role::Guest,
            peer_present: true,
            paired: true,
        };
        assert_eq!(
            serde_json::to_value(msg).unwrap(),
            json!({"type": "reconnected", "role": "guest", "peerPresent": true, "paired": true})
        );
        assert_eq!(
            serde_json::to_value(ServerMsg::PeerJoined { new_device: true }).unwrap(),
            json!({"type": "peer-joined", "newDevice": true})
        );
    }
}
