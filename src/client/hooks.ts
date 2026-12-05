import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';

const CHANGED = 'app:data-changed';

/** Tells every page to refetch, for example after a simulated webhook. */
export function notifyDataChanged(): void {
  window.dispatchEvent(new Event(CHANGED));
}

export function useData<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(load, deps);
  const reload = useCallback(() => {
    run()
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [run]);
  useEffect(() => {
    reload();
    window.addEventListener(CHANGED, reload);
    return () => window.removeEventListener(CHANGED, reload);
  }, [reload]);
  return { data, error, reload };
}

export function newKey(): string {
  return typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Tweens from the last shown value to the new one. Display only. */
export function useAnimatedNumber(value: number, opts: { duration?: number; from?: number } = {}): number {
  const duration = opts.duration ?? 500;
  const [shown, setShown] = useState(() => (prefersReducedMotion() ? value : opts.from ?? value));
  const last = useRef(shown);

  useEffect(() => {
    const start = last.current;
    if (start === value) return;
    const finish = () => {
      last.current = value;
      setShown(value);
    };
    if (prefersReducedMotion()) {
      finish();
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / duration);
      const v = start + (value - start) * (1 - Math.pow(1 - p, 3));
      last.current = v;
      setShown(v);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    // Frames do not run in a background tab, so make sure the final value lands.
    const safety = window.setTimeout(finish, duration + 200);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(safety);
    };
  }, [value, duration]);

  return shown;
}

/** Ids that appeared after the first load. Used to flash new table rows. */
export function useFresh(ids: string[] | null): Set<string> {
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(() => new Set());
  const joined = ids ? ids.join('|') : null;

  useEffect(() => {
    if (!ids) return;
    if (!seen.current) {
      seen.current = new Set(ids);
      return;
    }
    const added = ids.filter((id) => !seen.current!.has(id));
    if (added.length === 0) return;
    for (const id of added) seen.current.add(id);
    setFresh(new Set(added));
    const timer = window.setTimeout(() => setFresh(new Set()), 2400);
    return () => window.clearTimeout(timer);
  }, [joined]);

  return fresh;
}

/**
 * Positions a sliding highlight under the child marked data-active="true".
 * Put the returned style on an absolutely positioned element inside the container.
 */
export function useSlider<T extends HTMLElement>(active: unknown) {
  const ref = useRef<T>(null);
  const [style, setStyle] = useState<CSSProperties>({ opacity: 0 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const a = el.querySelector<HTMLElement>('[data-active="true"]');
      setStyle(
        a
          ? {
              opacity: 1,
              width: a.offsetWidth,
              height: a.offsetHeight,
              transform: `translate(${a.offsetLeft}px, ${a.offsetTop}px)`,
            }
          : { opacity: 0 },
      );
    };
    measure();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    void document.fonts?.ready.then(measure);
    return () => ro?.disconnect();
  }, [active]);

  return { ref, style };
}

export type SortDir = 'asc' | 'desc';

/** Client side sort for a table that is already loaded. */
export function useSort<T, K extends string>(
  rows: T[],
  columns: Record<K, (row: T) => string | number>,
  initial: { key: NoInfer<K>; dir: SortDir },
) {
  const [sort, setSort] = useState<{ key: K; dir: SortDir }>(initial);
  const sorted = useMemo(() => {
    const get = columns[sort.key];
    const out = [...rows].sort((a, b) => {
      const x = get(a);
      const y = get(b);
      if (typeof x === 'number' && typeof y === 'number') return x - y;
      return String(x).localeCompare(String(y));
    });
    return sort.dir === 'asc' ? out : out.reverse();
  }, [rows, sort]);
  const toggle = (key: K) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'desc' }));
  return { sorted, sort, toggle };
}
