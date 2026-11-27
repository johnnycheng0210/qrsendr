const UNITS = ["B", "KB", "MB", "GB", "TB"];

/** 1536 → "1.5 KB" (decimal units, like Windows Explorer and iOS show sizes). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "–";
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit++;
  }
  const digits = unit === 0 || value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

export function formatRate(bytesPerSecond: number): string {
  return bytesPerSecond > 0 ? `${formatBytes(bytesPerSecond)}/s` : "–";
}

/** Seconds → "45 s", "3 min", "1 h 5 min". */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "–";
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Smoothed transfer rate from (time, bytes) samples: an exponential moving
 * average, so the number on screen doesn't jitter with every sample.
 */
export class RateMeter {
  private lastTime: number | null = null;
  private lastBytes = 0;
  private lastMoved = 0;
  private rate = 0;

  /** `stallMs`: no new bytes for this long means "stalled": rate 0, so no time estimate. */
  constructor(
    private readonly smoothing = 0.3,
    private readonly stallMs = 2000,
  ) {}

  sample(timeMs: number, bytes: number): number {
    if (this.lastTime === null || bytes < this.lastBytes) {
      this.lastTime = timeMs;
      this.lastBytes = bytes;
      this.lastMoved = timeMs;
      return this.rate;
    }
    const dt = (timeMs - this.lastTime) / 1000;
    if (dt <= 0) return this.rate;
    if (bytes === this.lastBytes) {
      // Waiting (link down, phone locked): don't let the average decay towards a
      // tiny rate and a huge "time left". Start fresh once bytes move again.
      if (timeMs - this.lastMoved >= this.stallMs) this.rate = 0;
      this.lastTime = timeMs;
      return this.rate;
    }
    const instant = (bytes - this.lastBytes) / dt;
    this.rate = this.rate === 0 ? instant : this.rate + this.smoothing * (instant - this.rate);
    this.lastTime = timeMs;
    this.lastBytes = bytes;
    this.lastMoved = timeMs;
    return this.rate;
  }
}
