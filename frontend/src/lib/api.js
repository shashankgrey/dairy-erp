import axios from 'axios';

// In local dev, VITE_API_URL is unset, so this falls back to '/api',
// which Vite's dev server proxies to your local backend -- unchanged
// from before. In production (Vercel), VITE_API_URL is set to your
// deployed backend's real URL, since there's no dev proxy in a static
// build.
const api = axios.create({
  baseURL:
  import.meta.env.VITE_API_URL_TEST ||
  import.meta.env.VITE_API_URL ||
  '/api',
});

// ---- "Server is waking up" tracking -------------------------------
// The backend sleeps when unused (Render free plan) and takes up to a
// minute to wake. Requests simply wait meanwhile; this lets the app show
// a friendly message instead of looking frozen.
let pending = 0;
const listeners = new Set();
const notify = () => listeners.forEach((fn) => fn(pending));
export function onPendingChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// Start waking the server the moment the app opens -- even on the login
// screen -- so it's ready (or nearly) by the time it's needed.
export function wakeServer() {
  api.get('/health').catch(() => {});
}

api.interceptors.request.use((config) => {
  pending += 1;
  notify();
  const token = localStorage.getItem('token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

const done = () => { pending = Math.max(0, pending - 1); notify(); };

api.interceptors.response.use(
  (response) => { done(); return response; },
  (error) => {
    done();
    if (error.response?.status === 401) {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      // Don't redirect if we're already on the login page
      if (window.location.pathname !== '/login') {
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);

export default api;