import { useEffect, useRef, useState } from 'preact/hooks';
import { createStore, refreshStore, useStore } from './store';
import { parseHashRoute } from '../model/version';
import type { CoreVersion } from '../types';

// ---------- shared clock: one interval for every countdown (30s)
const nowStore = createStore(Math.floor(Date.now() / 1000));
let clock: ReturnType<typeof setInterval> | undefined;
export function useNow(): number {
  useEffect(() => {
    if (!clock) clock = setInterval(() => nowStore.set(Math.floor(Date.now() / 1000)), 30_000);
  }, []);
  return useStore(nowStore);
}

// ---------- hash router
export interface Route { name: 'browse' | 'bounty' | 'post' | 'me' | 'help' | 'v3' | 'v3bounty' | 'notfound'; id?: bigint; version?: CoreVersion; query: URLSearchParams }
/** `#/bounty/12` = v1 (unchanged links); `#/v2/bounty/12` = v2 core (ids restart per core). */
export function parseHash(h: string): Route {
  const qs = (h.replace(/^#/, '').split('?')[1]) ?? '';
  return { ...parseHashRoute(h), query: new URLSearchParams(qs) };
}
export function useRoute(): Route {
  const [r, setR] = useState(() => parseHash(location.hash));
  useEffect(() => {
    const on = () => setR(parseHash(location.hash));
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return r;
}

// ---------- async loader with refetch on refreshStore bumps
export interface Async<T> { data?: T; error?: string; loading: boolean; reload: () => void }
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): Async<T> {
  const refresh = useStore(refreshStore);
  const [n, setN] = useState(0);
  const [s, setS] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const seq = useRef(0);
  useEffect(() => {
    const my = ++seq.current;
    setS((p) => ({ data: p.data, loading: true }));
    fn().then(
      (data) => { if (my === seq.current) setS({ data, loading: false }); },
      (e) => { if (my === seq.current) setS({ error: e instanceof Error ? e.message : String(e), loading: false }); },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, refresh, n]);
  return { ...s, reload: () => setN((x) => x + 1) };
}

/** Clear stale data when the key changes (e.g. chain switch) so we never show mainnet data under a testnet header. */
export function useKeyed<T>(key: string, a: Async<T>): Async<T> {
  const k = useRef(key);
  const [stale, setStale] = useState(false);
  useEffect(() => { if (k.current !== key) { k.current = key; setStale(true); } }, [key]);
  useEffect(() => { if (!a.loading) setStale(false); }, [a.loading]);
  return stale ? { ...a, data: undefined } : a;
}

export function usePrefersReducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}
