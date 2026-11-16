export interface ClientConfig {
  iceServers: RTCIceServer[];
  /** Origin the phone should use for the QR link, when the PC's own URL isn't reachable from it. */
  publicOrigin: string | null;
  roomTtlMs: number;
}

const FALLBACK: ClientConfig = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
  publicOrigin: null,
  roomTtlMs: 600_000,
};

let cached: Promise<ClientConfig> | null = null;

export function loadConfig(): Promise<ClientConfig> {
  cached ??= fetch("/api/config", { cache: "no-store" })
    .then((res): Promise<Partial<ClientConfig>> | Partial<ClientConfig> => (res.ok ? res.json() : {}))
    .then((cfg) => ({ ...FALLBACK, ...cfg, iceServers: Array.isArray(cfg.iceServers) ? cfg.iceServers : FALLBACK.iceServers }))
    .catch(() => FALLBACK);
  return cached;
}
