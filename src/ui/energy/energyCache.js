/**
 * Session cache of in-flight/settled Energy requests, shared by the Usage and
 * Solar hooks (energy design §3, solar design §3.1): switching periods or views
 * back and forth doesn't refetch. Keys include the account and gas units, so
 * changed settings never read stale data. Nothing is persisted; `refresh`
 * clears it.
 */
import { addDays } from '../../engine/energy.js';

const cache = new Map();

/** The cached promise for `key`, starting `load()` the first time. Failures are never cached. */
export function cached(key, load) {
  if (!cache.has(key)) {
    const p = load();
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return cache.get(key);
}

/** Forget every cached response (the ↻ button; tests). */
export function clearEnergyCache() {
  cache.clear();
}

/**
 * London-day range → ISO instants for the API. London midnight is 23:00Z the
 * day before in summer and 00:00Z in winter; asking from 23:00Z the day before
 * covers both, and the engine drops anything outside the London days.
 */
export const toInstants = ({ from, to }) => [`${addDays(from, -1)}T23:00:00Z`, `${to}T00:00:00Z`];

/** Cache key for one fuel's readings over a London-day range. */
export const readingsKey = (prefix, fuel, range) => [prefix, fuel, ...toInstants(range)].join('|');
