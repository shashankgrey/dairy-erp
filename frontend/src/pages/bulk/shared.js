import { useCallback, useEffect, useState } from 'react';
import api from '../../lib/api';

export async function send(method, url, data) {
  try {
    return (await api({ method, url: '/bulk' + url, data })).data;
  } catch (e) {
    throw new Error(e.response?.data?.error || 'Could not reach the server');
  }
}

// Loads a bulk path; returns [data, error, reload].
export function useBulk(path) {
  const [state, setState] = useState({ path: null, data: null, error: '' });
  const load = useCallback(() => {
    send('get', path)
      .then((data) => setState({ path, data, error: '' }))
      .catch((e) => setState({ path, data: null, error: e.message }));
  }, [path]);
  useEffect(() => { load(); }, [load]);
  // Never show another client's or day's data while the new one is loading.
  return state.path === path ? [state.data, state.error, load] : [null, '', load];
}

export const rupees = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
export const showDate = (d) => d.split('-').reverse().join('-');
export const monthRange = (month) => {
  const [y, m] = month.split('-').map(Number);
  return `from=${month}-01&to=${month}-${new Date(y, m, 0).getDate()}`;
};

export const card = 'rounded-xl border border-border-light dark:border-border-dark bg-surface-light dark:bg-surface-dark p-4 shadow-card';
export const field = 'w-full rounded-lg border border-border-light dark:border-border-dark bg-surface-light dark:bg-surface-dark px-3 py-2';
export const btn = 'rounded-lg bg-brand-500 px-4 py-2 font-semibold text-white disabled:opacity-50';
export const btnLight = 'rounded-lg border border-border-light dark:border-border-dark px-3 py-2 text-sm';
export const th = 'px-2 py-2 text-left text-sm font-medium text-muted-light dark:text-muted-dark';
export const td = 'border-t border-border-light dark:border-border-dark px-2 py-2';
