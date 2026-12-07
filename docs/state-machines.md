# State machines and edge cases

QRsendr runs five state machines at once: the server's room, the connection on each device, and a sender and receiver per transfer. Most bad UX comes from a combination nobody thought about, such as a screen that spins forever or two devices disagreeing about the outcome. This file writes each machine down, lists the edge cases found by walking every state × event pair, and links each one to the code and test that cover it.

How it's verified:

- **Protocol (sender, receiver, router):** `packages/protocol/src/model.test.ts` is a seeded chaos test. Two simulated devices are put through thousands of random interleavings of message delivery, link cuts, page reloads, accept, decline, cancel on either side, and sends in both directions. It then checks four guarantees: (1) nothing hangs, (2) both sides agree on the outcome, (3) "complete" means byte-exact, (4) a device that lost its state never leaves the other waiting. `QRSENDR_CHAOS_SEEDS=3000` runs 3,000 scenarios in about 5 s, and `QRSENDR_CHAOS_TRACE=<seed>` prints a failing scenario step by step.
- **Server room:** a randomized operation-sequence test in `crates/signal/src/rooms.rs`.
- **Whole app:** `apps/web/e2e/edge-cases.spec.ts` and `recovery.spec.ts`, driving two real browsers.

## 1. Room (server)

```mermaid
stateDiagram-v2
  [*] --> Unjoined: create (PC)
  Unjoined --> Paired: join (phone)
  Unjoined --> [*]: 10 min, nobody joined (PC gets new code)
  Paired --> Reopened: reopen (PC shows QR again)
  Reopened --> Paired: join (new device takes over, old token revoked)
  Reopened --> Paired: original phone reconnects (invitation withdrawn)
  Paired --> [*]: nobody connected for 10 min
```

Either side can reconnect with its secret token at any time while the room exists. A stale socket is replaced by its reconnecting successor and can no longer relay messages.

## 2. PC connection

| State | Shown | Leaves when |
| --- | --- | --- |
| starting | spinner | room created → waiting; saved room rejoined → connecting/waiting |
| waiting | QR code | phone joins → connecting; code expires → fresh code (automatic) |
| connecting | "Connecting to your iPhone…" | link up → connected; ICE finds no path in 15 s → blocked; **link still down after 8 s → QR shown again** |
| connected | Ready / transfers | link breaks → reconnecting (in-place repair first) |
| reconnecting | "iPhone disconnected" | link back → connected; **still down after 8 s → QR shown again**; a new device scans → connecting (old transfers end) |
| blocked | network-blocked help | Try again → connecting |
| ended | error + new code | user starts over |

## 3. Phone connection

| State | Shown | Leaves when |
| --- | --- | --- |
| joining / connecting | "Connecting…" → **"Can't reach your PC" after 15 s**, retrying every 5 s | link up → connected; room unknown/taken → ended |
| connected | picker / transfers | link breaks → reconnecting |
| reconnecting | **"You're offline" immediately** if the phone has no network, else "Reconnecting…" → **"Can't reach your PC" after 15 s**; retries every 5 s | link back → connected; replaced by another device → ended |
| blocked | network-blocked help | Try again |
| ended | why, and "scan the QR code on your PC" | — |

## Screens and their exits

Rules:

- Every screen has one obvious way forward and one way out. Two controls never do the same thing.
- **Leaving always lands somewhere useful:** the PC on a fresh QR code, the phone on its start screen (Scan QR code).
- **Your own actions don't leave error screens behind.** Declining or cancelling goes straight back to Ready / the picker. The *other* device gets a calm grey note ("PC declined", "Cancelled on your iPhone"), not a red error.
- **Red is for real problems only** (failed, blocked, invalid link). Waiting on the network is amber.
- **Connection screens win.** Blocked or ended is shown instead of any leftover transfer card, so the way forward is always visible.

**PC**

| Screen | Header | Main card | Way forward | Way out |
| --- | --- | --- | --- | --- |
| Getting a code | — | spinner → "Can't reach QRsendr" after 10 s | (automatic) | Reload |
| QR code (waiting) | — | QR + privacy line; footer: Privacy · FAQ | phone scans | — (nothing to leave). On a phone: "Use this phone to send" |
| Connecting | — | "Connecting…" (+ QR after 8 s) | (automatic) | Cancel → fresh QR |
| Connected | QR code · Disconnect | Ready, or the QR card when asked (with Hide) | phone sends / Send files / drop | Disconnect (asks if a transfer runs) |
| Incoming | same | files, Save to Downloads / folder, Always accept | accept | Decline → back to Ready |
| Receiving / sending | same | progress | (automatic) | Cancel → back to Ready |
| Phone disconnected | Disconnect | "…disconnected. Waiting for it" (+ QR after 8 s); transfers paused | phone returns, or scans the QR | Disconnect |
| Network blocked | — | explanation + hotspot steps | Try again | Start over → fresh QR |
| Ended | — | why | Get a new code | — |

**Phone**

| Screen | Header | Main card | Way forward | Way out |
| --- | --- | --- | --- | --- |
| Start page (site opened directly) | — | "Connect to your PC" | Scan QR code | "Use this phone as the PC" (and back) |
| Joining / connecting | — | "Connecting…" → "Can't reach your PC" after 15 s | (automatic) / Scan QR code | Cancel → start page |
| Connected | Disconnect | picker + privacy line | Photos & videos / Files | Disconnect → start page (asks if a transfer runs) |
| Sending / receiving | Disconnect | progress | (automatic) | Cancel → back to the picker |
| Received | Disconnect | Save to Photos or Files | save | Done (asks before discarding unsaved files) |
| Reconnecting / offline / can't reach | Disconnect | what's wrong; retries every 5 s; transfers paused | (automatic) / Scan QR code | Disconnect |
| Network blocked | — | explanation + hotspot steps | Try again | Cancel → start page |
| Ended (PC disconnected, code used/expired) | — | why | Scan QR code | — |
| Broken link | — | "Link not valid" | Scan QR code | Go to the start page |
| Unsupported browser | — | "This browser can't connect" | Copy link (to open in Safari/Chrome) | — |
| Privacy | — | details | Back to QRsendr (returns to the session it came from) | — |

## 4. Link repair (both devices)

```mermaid
stateDiagram-v2
  Connected --> Unhealthy: ICE disconnected
  Unhealthy --> Connected: heals within 4 s (choppy Wi‑Fi)
  Unhealthy --> Repairing: still broken after 4 s / ICE failed
  Repairing --> Connected: ICE restart finds a new path (same connection, nothing lost)
  Repairing --> Rebuilding: no path within 8 s, or the other side lost the connection (page reload)
  Rebuilding --> Connected: new connection; transfers resume from the last chunk received
```

## 5. Transfer (sender ⇄ receiver)

Sender: `awaiting-accept → sending ⇄ interrupted → finishing → complete`, or `rejected` / `failed`.
Receiver: `pending → receiving → complete`, or `rejected` / `failed`.

The rules that make it robust:

- **New channel:** a receiver mid-transfer sends `resume` (positions). A finished receiver repeats its outcome: `done`, or `reject`.
- **Unknown transfer:** a device asked to `resume` or `accept` a transfer it doesn't have answers `reject`.
- **Waiting too long:** a sender stuck *interrupted* on a live link for 5 s gives up and says so (the other page was reloaded).
- **Cancelled while the link was down:** a sender in that state repeats the cancel when the link returns.
- **Crossed messages:** a cancel that crosses the receiver's "all saved" resolves to *complete*, because every byte did arrive.
- **Partial batches:** files that fully arrived before a batch stopped are kept and listed. Everything else is discarded, never half-written.

## Edge cases

| # | Situation | Before | Now | Test |
| --- | --- | --- | --- | --- |
| 1 | Phone cancels while the link is down | PC "Receiving…" forever | Cancel delivered when the link returns | edge-cases: cancelling on the phone while the link is down |
| 2 | Phone page reloads mid-transfer | PC waits forever | PC: "The other device no longer has this transfer" | edge-cases: phone page reloads |
| 3 | PC page reloads mid-transfer | phone waits forever | Phone: "…send the files again" + Send again | transfer: PC page reloads mid-transfer |
| 4 | Phone vanishes before the link is up | PC "Connecting…" forever | QR code offered after 8 s | edge-cases: phone vanishes before the connection is up |
| 5 | PC vanishes right after the scan | phone "Connecting…" forever | "Can't reach your PC" after 15 s, retrying | edge-cases: PC never connects after the scan |
| 6 | Phone loses Wi‑Fi | endless spinner | "You're offline", auto-resume | recovery: phone says it's offline |
| 7 | PC closed for good | phone spins | "Can't reach your PC" + scan hint | recovery: stops spinning |
| 8 | Phone page closed for good | PC waits | QR shown after 8 s; rescan joins the same session | recovery: phone's page is closed |
| 9 | Choppy Wi‑Fi blip | full reconnect, resend in-flight data | in-place ICE repair, nothing resent | recovery: choppy network |
| 10 | Cancel crosses "all saved" | devices disagree | both say complete | chaos test (seed 116) |
| 11 | Batch cancelled after some files finished | "Transfer stopped" (silent about saved files) | "1 of 2 files arrived completely and were saved" + list | edge-cases: batch stopped part-way |
| 12 | Folder permission declined | nothing happened | clear message; Downloads still offered | edge-cases: declining folder access |
| 13 | Auto-accept into a folder whose permission lapsed | transfer would fail | falls back to the normal prompt | (session logic) |
| 14 | Server restarts while devices are connected | worked until a drop, then stuck | keeps working; on a later drop the PC shows a fresh code and the phone says to scan it | (session logic) |
| 15 | Original phone returns while the QR is re-shown | — | code withdrawn; nobody else can join | recovery: original phone comes back first |
| 16 | QR re-shown and another phone scans | — | new phone takes over; old page told "pairing has ended" | recovery: QR code on demand |
| 17 | Two QR scans of a used code | — | second phone: "Another device already used this code" | transfer: a used QR code |
| 18 | Files picked while sending | had to wait | queued, sent next; optional auto-accept | recovery: queued and auto-accepted |

| 19 | PC page reloaded while the phone was away | showed the used-up code ("already used") | waits, then re-opens a working code after 8 s | audit: PC reloaded while the phone is away |
| 20 | Server forgot the room while the phone was away | dead-end error | fresh code | (session logic) |
| 21 | Second batch to the phone before the first was saved | first batch vanished from "Save" | both kept, "2 files ready to save" | audit: two batches with the same file name |
| 22 | Same file name in two batches to the phone | first copy overwritten, unreadable | each transfer staged separately | audit: two batches with the same file name |
| 23 | Files dropped on the PC during a send | queued invisibly | ignored | audit: dropped while sending |
| 24 | Hundreds of files picked at once | file list too big for one message: hung "Waiting to accept" | sent in parts of 250 | audit: hundreds of files |

### Known, accepted behaviour

- **Cancel after all files arrived:** if the phone cancels and starts a new transfer before the PC's "all saved" arrives, the phone shows the old one as cancelled although the PC kept every file (byte-exact). This is harmless and the chaos test accepts it explicitly.
- **Staged received files on the phone:** files received by the phone and not yet saved are lost if the page is closed. iOS ignores the "leave page?" warning.
- **Wi‑Fi to cellular:** if the phone switches from Wi‑Fi to cellular, the link either reroutes through the internet (the pill says "Different networks") or the devices can't see each other, which shows the offline or unreachable states.
