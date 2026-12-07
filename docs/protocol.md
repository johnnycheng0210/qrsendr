# Protocols

## Signaling (WebSocket `/ws`, JSON text frames)

The server only introduces the two devices. It never sees file bytes and doesn't inspect `signal` payloads. It's a Cloudflare Worker, with one Durable Object per room (`apps/signal`).

**Routing:** a connection belongs to exactly one room, so the room travels in the URL. Cloudflare then sends the socket straight to that room's object:
- `/ws` opens a **new** room (the Worker picks a fresh random id); the client then sends `create`.
- `/ws?room=<id>` **joins or reconnects** to room `<id>`; the client then sends `join` or `reconnect` for that same id.

| Direction | Message | Notes |
| --- | --- | --- |
| PC → server | `{"type":"create"}` | Opens a room; the PC becomes its host |
| server → PC | `{"type":"created","roomId","token","ttlMs"}` | `roomId`: 128 random bits (hex), shown in the QR code. `token`: secret for reconnecting |
| phone → server | `{"type":"join","roomId"}` | Single use: a second join gets `room-taken` |
| server → phone | `{"type":"joined","roomId","token"}` | |
| either → server | `{"type":"reconnect","roomId","token"}` | After a dropped socket (e.g. the phone locked). Replaces a stale connection |
| server → either | `{"type":"reconnected","role","peerPresent"}` | |
| server → other | `{"type":"peer-joined"}` / `{"type":"peer-left"}` | The PC (re)offers on `peer-joined` |
| either ↔ other | `{"type":"signal","data":{…}}` | Relayed verbatim (see below) |
| server → PC | `{"type":"expired"}` | Unjoined room hit its 10-minute TTL |
| either → server | `{"type":"ping"}` | Keepalive every 25 s (proxies drop silent WebSockets). Answered `{"type":"pong"}` at the edge without waking the room |
| server → either | `{"type":"error","code","message"}` | `room-not-found`, `room-taken`, `forbidden`, `rate-limited`, `not-in-room`, `not-host`, `peer-absent`, `bad-message`, `already-in-room` |

Room rules:
- An unjoined room expires 10 minutes after creation, and its host is told (`expired`).
- A paired room lives while either side is connected, and for 10 minutes after the last disconnect, so a transfer can always re-pair. A room's record is deleted when it expires.
- Each connection is limited to 64 KiB frames and about 20 messages/s (burst 100); a flood closes it.
- Each address may open 30 new codes and 120 connections a minute.

`signal.data` (between the browsers): `{kind:"offer"|"answer", sid, sdp}`, `{kind:"candidate", sid, candidate}`, `{kind:"restart"}`. `sid` identifies one negotiation, so late candidates from an earlier attempt are dropped. The PC is always the offerer. The phone asks for a fresh offer with `restart`.

## Transfer (one reliable, ordered WebRTC data channel, label `qrsendr`)

Implemented in `packages/protocol` (pure TypeScript, unit tested).

**Binary chunk:** `[fileId u32 BE][chunkIndex u32 BE][payload]`. The payload is `chunkSize` bytes (64 KiB by default; smaller if the remote `max-message-size` requires it), and the last chunk of a file is shorter. An empty file has no chunks.

**Control messages (JSON text):**

| Message | Direction | Meaning |
| --- | --- | --- |
| `manifest {transferId, chunkSize, files:[{id,name,size,type,lastModified}]}` | phone → PC | Files on offer |
| `accept {transferId}` | PC → phone | Go ahead |
| `reject {transferId, reason?}` | either | Declined, cancelled, or failed. The other side stops and discards partial files |
| `fileDone {transferId, id, size}` | phone → PC | All chunks of a file sent. The PC checks the byte count, then commits the file |
| `resume {transferId, files:[{id,nextChunk}]}` | PC → phone | Sent on every new channel while a transfer is underway: continue from these chunk indexes. Also implies `accept` |
| `done {transferId}` | both | Phone: everything sent. PC: everything saved (completes the transfer on both sides) |

**Rules:**

- Files are sent in manifest order, chunks in index order. The receiver rejects gaps and wrong lengths, and ignores duplicates (which can happen around a resume).
- Backpressure: the sender pauses while `bufferedAmount > 4 MiB` and continues on `bufferedamountlow` (threshold 1 MiB).
- The sender reads files in 1 MiB blocks with one block of read-ahead (`File.slice()`), so a file is never fully in memory. The receiver batches chunks into roughly 1 MiB writes.
- Integrity: DTLS already authenticates and encrypts the channel, so there's no per-file hash. Byte counts are checked per chunk and per file.
- After a reconnect, chunks the receiver already has are never re-sent. Duplicate `manifest`, `fileDone` and `done` messages are harmless.
