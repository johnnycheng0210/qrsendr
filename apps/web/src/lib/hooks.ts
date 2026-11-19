import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { RateMeter } from "./format.ts";
import type { Store } from "./store.ts";

export function useStore<T extends object>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

export interface LiveProgress {
  done: number;
  total: number;
  rate: number;
  /** Seconds remaining, or NaN when unknown. */
  eta: number;
}

/**
 * Poll a fast-changing counter a few times a second while `active`, instead of
 * re-rendering on every chunk.
 */
export function useLiveProgress(read: () => { done: number; total: number } | null, active: boolean, intervalMs = 200): LiveProgress | null {
  const [value, setValue] = useState<LiveProgress | null>(null);
  const meter = useRef(new RateMeter());
  const readRef = useRef(read);
  readRef.current = read;

  useEffect(() => {
    const tick = () => {
      const p = readRef.current();
      if (!p) return setValue(null);
      const rate = meter.current.sample(performance.now(), p.done);
      const eta = rate > 0 ? (p.total - p.done) / rate : Number.NaN;
      setValue({ ...p, rate, eta });
    };
    tick();
    if (!active) return;
    meter.current = new RateMeter();
    const timer = setInterval(tick, intervalMs);
    return () => {
      clearInterval(timer);
      tick();
    };
  }, [active, intervalMs]);

  return value;
}

/** Keep the screen on while `active` (best effort; Safari 16.4+, Chrome). */
export function useWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = async () => {
      try {
        if (document.visibilityState === "visible") lock = await navigator.wakeLock.request("screen");
        if (cancelled) await lock?.release();
      } catch {
        /* not allowed (e.g. low battery); transfers still resume after a lock */
      }
    };
    void acquire();
    // The lock is released whenever the page is hidden; take it again on return.
    const onVisible = () => document.visibilityState === "visible" && void acquire();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release().catch(() => {});
    };
  }, [active]);
}

/** Whole seconds since the component mounted (remount it to restart the count). */
export function useSecondsSinceMount(): number {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return Math.floor((now - start) / 1000);
}
