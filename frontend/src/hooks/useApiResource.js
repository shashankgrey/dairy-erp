import { useState, useEffect, useCallback } from 'react';

// Collapses the loading/error/reload boilerplate that was hand-written
// fresh on every list and detail page (Customers, Products, Suppliers,
// CustomerProfile, etc.) into one hook.
//
// `fetcher` must be a function memoized with useCallback by the caller,
// with whatever dependencies (filters, page, id, date...) it actually
// reads. When those dependencies change, the fetcher's identity
// changes, which is what triggers a reload here -- this mirrors the
// exact useCallback+useEffect shape the pages already used by hand, so
// converting a page to use this hook is a close to 1:1 swap.
//
// `fetcher` can return anything -- a flat array, an object like
// { data, pagination }, or a combined object from a Promise.all of
// several endpoints. The hook doesn't assume a shape; the caller reads
// whatever it returned back out of `data`.
// Optional `cacheKey`: the last successful result is kept on the device
// and shown instantly next time (e.g. products on the Billing screen),
// while fresh data loads in the background. Used for lists that change
// rarely, so the owner can start tapping before the server is awake.
const CACHE_PREFIX = 'cache:';

function readCache(key) {
  if (!key) return null;
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearApiCache() {
  try {
    Object.keys(localStorage).filter((k) => k.startsWith(CACHE_PREFIX)).forEach((k) => localStorage.removeItem(k));
  } catch { /* storage unavailable */ }
}

export function useApiResource(fetcher, { cacheKey } = {}) {
  const [data, setData] = useState(() => readCache(cacheKey));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetcher();
      setData(result);
      if (cacheKey) {
        try { localStorage.setItem(CACHE_PREFIX + cacheKey, JSON.stringify(result)); } catch { /* full or blocked */ }
      }
    } catch (err) {
      console.error('Failed to load data:', err);
      setError(err.response?.data?.error || 'Could not load data. Check that the backend is running.');
    } finally {
      setLoading(false);
    }
  }, [fetcher, cacheKey]);

  useEffect(() => { reload(); }, [reload]);

  return { data, setData, loading, error, reload };
}