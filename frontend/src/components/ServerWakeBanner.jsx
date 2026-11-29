import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { onPendingChange } from '../lib/api';

// Shows a calm message when the server is slow to answer (it sleeps
// after ~15 minutes of no use and needs up to a minute to wake), so the
// app never looks frozen. Appears only if a request takes over 2.5 s.
export default function ServerWakeBanner() {
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    let timer = null;
    const off = onPendingChange((pending) => {
      if (pending > 0 && !timer) {
        timer = setTimeout(() => setSlow(true), 2500);
      } else if (pending === 0) {
        clearTimeout(timer);
        timer = null;
        setSlow(false);
      }
    });
    return () => { off(); clearTimeout(timer); };
  }, []);

  if (!slow) return null;
  return (
    <div
      role="status"
      className="fixed top-3 left-1/2 -translate-x-1/2 z-[60] max-w-[92vw] flex items-center gap-3 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-amber-900 dark:text-amber-200 px-4 py-3 shadow-lg text-sm"
    >
      <Loader2 size={18} className="animate-spin shrink-0" />
      <span>
        <b>Connecting to the shop server…</b> After a long break this can take up to a minute. Please wait, nothing is lost.
      </span>
    </div>
  );
}
