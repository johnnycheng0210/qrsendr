/**
 * Model-based ("chaos") test of the whole transfer state machine.
 *
 * Two devices, each with a TransferRouter, talk over a simulated link we control
 * message by message. A seeded random scheduler interleaves everything a user or
 * network can do: deliver some messages, cut the link, bring it back, reload a page
 * (losing all state), accept / decline / cancel on either side, start transfers in
 * both directions. Then the network heals, every pending prompt is answered, and we
 * check the guarantees that make the UX trustworthy:
 *
 *   1. Nothing hangs: every transfer still known to a device ends complete, rejected or failed.
 *   2. Both sides agree: complete ⇔ complete; otherwise both rejected/failed.
 *   3. Complete means intact: every byte of every file arrived, in order.
 *   4. A device that lost a transfer (reload) never leaves the other side waiting.
 */
import { describe, expect, it } from "vitest";
import type { DataChannelLike } from "./channel.ts";
import type { ManifestMessage } from "./messages.ts";
import { TransferReceiver } from "./receiver.ts";
import { TransferRouter } from "./router.ts";
import { TransferSender } from "./sender.ts";
import { MemorySink, memorySource, patternBytes } from "./testing.ts";

const CHUNK = 256;
const BACKPRESSURE = { highWater: 4 * CHUNK, lowWater: CHUNK };
/** Steps a sender may sit "interrupted" on a live link before giving up (the web hub's 5 s watchdog). */
const WATCHDOG_STEPS = 30;

// ---- deterministic randomness --------------------------------------------------

function rng(seed: number) {
  let x = seed >>> 0 || 0x9e3779b9;
  const next = () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 0x1_0000_0000;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    chance: (p: number) => next() < p,
  };
}
type Rng = ReturnType<typeof rng>;

/** QRSENDR_CHAOS_TRACE=<seed> prints every action and state change of that scenario. */
const TRACE_SEED = Number(process.env.QRSENDR_CHAOS_TRACE ?? 0);
let tracing = false;
const trace = (msg: string) => tracing && console.log(msg);

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

// ---- simulated link --------------------------------------------------------------

type Listener = () => void;
type Payload = string | ArrayBuffer;
const sizeOf = (d: Payload) => (typeof d === "string" ? d.length : d.byteLength);

class SimChannel implements DataChannelLike {
  readyState = "open";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  private listeners = new Map<string, Set<Listener>>();
  constructor(private readonly outbox: Payload[]) {}
  send(data: Payload): void {
    if (this.readyState !== "open") throw Object.assign(new Error("closed"), { name: "InvalidStateError" });
    this.bufferedAmount += sizeOf(data);
    this.outbox.push(data);
  }
  delivered(bytes: number): void {
    const before = this.bufferedAmount;
    this.bufferedAmount -= bytes;
    if (before > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) this.emit("bufferedamountlow");
  }
  close(): void {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    this.emit("close");
  }
  addEventListener(type: string, l: Listener): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(l);
  }
  removeEventListener(type: string, l: Listener): void {
    this.listeners.get(type)?.delete(l);
  }
  private emit(type: string): void {
    for (const l of [...(this.listeners.get(type) ?? [])]) l();
  }
}

// ---- devices ---------------------------------------------------------------------

interface SentRecord {
  sender: TransferSender;
  data: Uint8Array[];
  device: Device;
  epoch: number;
}
interface ReceivedRecord {
  receiver: TransferReceiver;
  sinks: Map<number, MemorySink>;
  device: Device;
  epoch: number;
  decided: boolean;
}

class Device {
  router!: TransferRouter;
  /** Bumped on every page reload; transfers from older epochs are gone with the page. */
  epoch = 0;
  interruptedFor = 0;
  constructor(
    readonly name: string,
    private readonly world: World,
  ) {
    this.boot();
  }

  boot(): void {
    this.router = new TransferRouter((manifest) => this.offer(manifest));
  }

  reload(): void {
    this.epoch++;
    this.router.detach();
    this.boot();
    this.interruptedFor = 0;
  }

  private offer(manifest: ManifestMessage): void {
    const sinks = new Map<number, MemorySink>();
    const receiver = new TransferReceiver(manifest, {
      onStateChange: (st, d) => trace(`  ${this.name}#${this.epoch} receiver ${manifest.transferId} → ${st}${d ? ` (${d})` : ""}`),
      createSink: async (file) => {
        const sink = new MemorySink();
        sinks.set(file.id, sink);
        return sink;
      },
      writeBatchSize: 2 * CHUNK,
    });
    this.router.setIncoming(receiver);
    this.world.received.push({ receiver, sinks, device: this, epoch: this.epoch, decided: false });
  }

  send(r: Rng): void {
    const current = this.router.outgoing;
    if (current && !current.isFinished) return;
    const transferId = `${this.name}-${this.world.nextId++}`;
    const count = 1 + r.int(3);
    const data = Array.from({ length: count }, (_, i) => patternBytes(r.int(CHUNK * 24), r.int(1e9) + i));
    const sender = new TransferSender({
      transferId,
      files: data.map((d, i) => memorySource(i, `f${i}`, d)),
      chunkSize: CHUNK,
      readBlockSize: 4 * CHUNK,
      backpressure: BACKPRESSURE,
      onStateChange: (st, d) => trace(`  ${this.name}#${this.epoch} sender ${transferId} → ${st}${d ? ` (${d})` : ""}`),
    });
    this.router.setOutgoing(sender);
    this.world.sent.push({ sender, data, device: this, epoch: this.epoch });
  }
}

class World {
  sent: SentRecord[] = [];
  received: ReceivedRecord[] = [];
  nextId = 1;
  readonly pc = new Device("pc", this);
  readonly phone = new Device("phone", this);
  private toPhone: Payload[] = [];
  private toPc: Payload[] = [];
  private pcEnd: SimChannel | null = null;
  private phoneEnd: SimChannel | null = null;
  up = false;

  connect(): void {
    trace("link up");
    this.toPhone = [];
    this.toPc = [];
    this.pcEnd = new SimChannel(this.toPhone);
    this.phoneEnd = new SimChannel(this.toPc);
    this.up = true;
    this.pc.router.attach(this.pcEnd);
    this.phone.router.attach(this.phoneEnd);
  }

  cut(): void {
    if (!this.up) return;
    trace("link cut");
    this.up = false;
    this.toPhone.length = 0;
    this.toPc.length = 0;
    this.pcEnd?.close();
    this.phoneEnd?.close();
    this.pc.router.detach();
    this.phone.router.detach();
  }

  /** A page reload drops that page's connection too; the link comes back with the new page. */
  reload(device: Device): void {
    trace(`reload ${device.name}`);
    this.cut();
    device.reload();
  }

  /** Deliver up to `max` messages in each direction. Returns how many moved. */
  deliver(max: number): number {
    let moved = 0;
    for (const [queue, from, to] of [
      [this.toPhone, () => this.pcEnd, this.phone],
      [this.toPc, () => this.phoneEnd, this.pc],
    ] as const) {
      for (let i = 0; i < max && this.up && queue.length > 0; i++) {
        const data = queue.shift()!;
        if (typeof data === "string") trace(`  deliver → ${to.name}: ${data.slice(0, 90)}`);
        from()?.delivered(sizeOf(data));
        to.router.handleMessage(data);
        moved++;
      }
    }
    return moved;
  }

  get queued(): number {
    return this.toPhone.length + this.toPc.length;
  }

  /** The web hub's watchdog: a sender stuck "interrupted" on a live link gives up. */
  watchdog(): void {
    for (const device of [this.pc, this.phone]) {
      const out = device.router.outgoing;
      if (this.up && out?.state === "interrupted") {
        if (++device.interruptedFor > WATCHDOG_STEPS) {
          trace(`watchdog cancels ${out.transferId}`);
          out.cancel("The other device was restarted");
          device.interruptedFor = 0;
        }
      } else {
        device.interruptedFor = 0;
      }
    }
  }
}

// ---- scenario ----------------------------------------------------------------------

async function run(seed: number): Promise<World> {
  tracing = seed === TRACE_SEED;
  const r = rng(seed);
  const w = new World();
  w.connect();
  const decide = (rec: ReceivedRecord, accept: boolean) => {
    rec.decided = true;
    if (accept) rec.receiver.accept();
    else rec.receiver.reject("Declined");
  };
  const live = (rec: ReceivedRecord) => rec.epoch === rec.device.epoch && rec.device.router.incoming === rec.receiver;

  for (let step = 0; step < 400; step++) {
    const roll = r.next();
    if (roll < 0.55) w.deliver(1 + r.int(6));
    else if (roll < 0.62) (r.chance(0.5) ? w.pc : w.phone).send(r);
    else if (roll < 0.7) {
      for (const rec of w.received) if (!rec.decided && live(rec) && r.chance(0.5)) decide(rec, r.chance(0.85));
    } else if (roll < 0.74) (w.up ? w.cut() : w.connect());
    else if (roll < 0.76) w.reload(r.chance(0.5) ? w.pc : w.phone);
    else if (roll < 0.78) {
      const d = r.chance(0.5) ? w.pc : w.phone;
      trace(`${d.name} cancels outgoing ${d.router.outgoing?.transferId}`);
      d.router.outgoing?.cancel("Cancelled by user");
    } else if (roll < 0.8) {
      const d = r.chance(0.5) ? w.pc : w.phone;
      trace(`${d.name} cancels incoming ${d.router.incoming?.transferId}`);
      d.router.incoming?.reject("Cancelled by user");
    }
    else if (!w.up && roll < 0.86) w.connect();
    w.watchdog();
    await flush();
  }

  // Heal: link up, answer every prompt, let everything settle.
  if (!w.up) w.connect();
  let quiet = 0;
  for (let i = 0; i < 5000 && quiet < 40; i++) {
    for (const rec of w.received) if (!rec.decided && live(rec)) decide(rec, true);
    const moved = w.deliver(50);
    w.watchdog();
    await flush();
    quiet = moved === 0 && w.queued === 0 ? quiet + 1 : 0;
  }
  return w;
}

function check(w: World, seed: number): void {
  const where = `seed ${seed}`;
  const terminal = new Set(["complete", "rejected", "failed"]);
  const alive = (device: Device, epoch: number) => device.epoch === epoch;

  for (const s of w.sent) {
    if (!alive(s.device, s.epoch)) continue; // that page was reloaded; the transfer went with it
    // After a reload the same transfer can have been offered to the new page again; the live record counts.
    const recs = w.received.filter((r) => r.receiver.transferId === s.sender.transferId);
    const rec = recs.find((r) => alive(r.device, r.epoch)) ?? recs.at(-1);
    // 1. Nothing hangs.
    expect(terminal.has(s.sender.state), `${where}: sender ${s.sender.transferId} stuck in ${s.sender.state}`).toBe(true);
    if (s.sender.state === "complete") {
      // 3. Complete means intact (the receiver may have reloaded after finishing: still intact then).
      expect(rec, `${where}: ${s.sender.transferId} complete but never received`).toBeDefined();
      expect(rec!.receiver.state, `${where}: ${s.sender.transferId} sender complete, receiver ${rec!.receiver.state}`).toBe("complete");
      s.data.forEach((bytes, id) => expect(rec!.sinks.get(id)?.bytes() ?? new Uint8Array(), `${where}: file ${id}`).toEqual(bytes));
    }
  }

  for (const rec of w.received) {
    if (!alive(rec.device, rec.epoch)) continue;
    const s = w.sent.find((x) => x.sender.transferId === rec.receiver.transferId)!;
    expect(terminal.has(rec.receiver.state), `${where}: receiver ${rec.receiver.transferId} stuck in ${rec.receiver.state}`).toBe(true);
    // 2. Both sides agree. Exceptions, both harmless: the sender's page is gone (4), or the
    // sender gave up and moved on to a newer transfer before the receiver's late "all saved"
    // reached it. Then a receiver that completed must hold exact files.
    const superseded = s.device.router.outgoing !== s.sender;
    if (alive(s.device, s.epoch) && !(superseded && rec.receiver.state === "complete")) {
      expect(rec.receiver.state === "complete", `${where}: ${rec.receiver.transferId} receiver ${rec.receiver.state} vs sender ${s.sender.state}`).toBe(
        s.sender.state === "complete",
      );
    } else if (rec.receiver.state === "complete") {
      // (sender gone or superseded)
      s.data.forEach((bytes, id) => expect(rec.sinks.get(id)?.bytes(), `${where}: file ${id}`).toEqual(bytes));
    }
    // A transfer stopped part-way may keep the files that fully arrived before it stopped, but
    // anything committed must be a complete, exact file; everything else was discarded.
    for (const [id, sink] of rec.sinks) {
      if (sink.closed && sink.aborted === null) {
        expect(sink.bytes(), `${where}: committed file ${id} of ${rec.receiver.transferId} is not exact`).toEqual(s.data[id]);
      }
    }
  }
}

describe("transfer state machine under chaos", () => {
  const SEEDS = Number(process.env.QRSENDR_CHAOS_SEEDS ?? 300);
  it(`keeps its guarantees across ${SEEDS} random scenarios`, async () => {
    let transfers = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const w = await run(seed);
      check(w, seed);
      transfers += w.sent.length;
    }
    // Sanity: the scenarios actually exercised a lot of transfers.
    expect(transfers).toBeGreaterThan(SEEDS);
  }, 120_000);
});
