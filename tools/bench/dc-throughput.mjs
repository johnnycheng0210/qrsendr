// Raw RTCDataChannel throughput between two browser pages over loopback, no app code.
// Usage: node tools/bench/dc-throughput.mjs [chromium|webkit sender]  (receiver: chromium)
import { chromium, webkit } from "@playwright/test";

const senderEngine = process.argv[2] ?? "chromium";
const TOTAL = 256 * 1024 * 1024;
const args = ["--disable-features=WebRtcHideLocalIpsWithMdns"];
const pcB = await chromium.launch({ args });
const phoneB = senderEngine === "webkit" ? await webkit.launch() : await chromium.launch({ args });
const rx = await pcB.newPage();
const tx = await phoneB.newPage();
await rx.goto("about:blank");
await tx.goto("about:blank");

async function run(chunk, high, low) {
  // Offer from rx (PC is the offerer in PC Drop).
  const offer = await rx.evaluate(async () => {
    window.pc = new RTCPeerConnection();
    window.dc = pc.createDataChannel("b", { ordered: true });
    dc.binaryType = "arraybuffer";
    window.got = 0;
    window.t0 = 0;
    window.doneAt = 0;
    dc.onmessage = (e) => { if (!t0) t0 = performance.now(); got += e.data.byteLength; if (got >= window.target) doneAt = performance.now(); };
    await pc.setLocalDescription();
    await new Promise((r) => (pc.onicegatheringstatechange = () => pc.iceGatheringState === "complete" && r()));
    return pc.localDescription.sdp;
  });
  await rx.evaluate((t) => (window.target = t), TOTAL);
  const answer = await tx.evaluate(async (sdp) => {
    window.pc = new RTCPeerConnection();
    window.chan = new Promise((r) => (pc.ondatachannel = (e) => r(e.channel)));
    await pc.setRemoteDescription({ type: "offer", sdp });
    await pc.setLocalDescription();
    await new Promise((r) => (pc.iceGatheringState === "complete" ? r() : (pc.onicegatheringstatechange = () => pc.iceGatheringState === "complete" && r())));
    return pc.localDescription.sdp;
  }, offer);
  await rx.evaluate((sdp) => pc.setRemoteDescription({ type: "answer", sdp }), answer);
  const info = await tx.evaluate(async ([chunk, high, low, total]) => {
    const dc = await chan;
    if (dc.readyState !== "open") await new Promise((r) => (dc.onopen = r));
    dc.bufferedAmountLowThreshold = low;
    const buf = new ArrayBuffer(chunk);
    const t0 = performance.now();
    for (let sent = 0; sent < total; sent += chunk) {
      if (dc.bufferedAmount > high) await new Promise((r) => (dc.onbufferedamountlow = r));
      dc.send(buf);
    }
    return { max: pc.sctp?.maxMessageSize, queuedMs: performance.now() - t0 };
  }, [chunk, high, low, TOTAL]);
  await rx.waitForFunction(() => doneAt > 0, null, { timeout: 120000 });
  const ms = await rx.evaluate(() => doneAt - t0);
  await rx.evaluate(() => pc.close());
  await tx.evaluate(() => pc.close());
  console.log(`${senderEngine}→chromium chunk=${chunk / 1024}KiB high=${high / 1048576}MiB low=${low / 1048576}MiB: ${(TOTAL / 1048576 / (ms / 1000)).toFixed(0)} MB/s (remote max-message-size ${info.max})`);
}

const KiB = 1024, MiB = 1024 * 1024;
for (const [c, h, l] of [[64 * KiB, 4 * MiB, 1 * MiB], [64 * KiB - 8, 4 * MiB, 1 * MiB], [256 * KiB - 8, 4 * MiB, 1 * MiB], [64 * KiB, 8 * MiB, 2 * MiB], [16 * KiB, 4 * MiB, 1 * MiB]]) {
  await run(c, h, l);
}
await pcB.close();
await phoneB.close();
