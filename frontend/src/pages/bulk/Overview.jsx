import { useState } from 'react';
import { Link } from 'react-router-dom';
import { card, field, rupees, today, useBulk } from './shared';

export default function Overview() {
  const [day, setDay] = useState(today());
  const [entries, entriesError] = useBulk(`/entries?from=${day}&to=${day}`);
  const [clients, clientsError] = useBulk('/clients');
  const error = entriesError || clientsError;
  if (error) return <p className="text-balance-overdue">{error}</p>;

  const sum = (list, key) => list.reduce((t, r) => t + Math.round(r[key] * 100), 0) / 100;
  const bills = entries?.bills.filter((b) => !b.cancelled) ?? [];
  const cards = entries && clients ? [
    ['Supplied', sum(bills, 'total')],
    ['Cash on bills', sum(bills.filter((b) => b.pay_mode === 'cash'), 'total')],
    ['Dues collected', sum(entries.payments.filter((p) => !p.cancelled), 'amount')],
    ['Total pending', sum(clients, 'due')],
  ] : [];
  const owing = (clients ?? []).filter((c) => c.due > 0).sort((a, b) => b.due - a.due);
  return (
    <>
      <input type="date" className={`${field} !w-auto`} value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
      {cards.length === 0 && <p>Loading…</p>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {cards.map(([label, value]) => (
          <div key={label} className={card}>
            <p className="text-sm text-muted-light dark:text-muted-dark">{label}</p>
            <p className="text-xl font-bold">{rupees(value)}</p>
          </div>
        ))}
      </div>
      <div className={card}>
        <h2 className="mb-2 font-semibold">Pending from bulk clients</h2>
        {clients && owing.length === 0 && <p className="text-sm">Nothing pending.</p>}
        {owing.map((c) => (
          <Link key={c.id} to={`/bulk/clients/${c.id}`} className="flex justify-between border-t border-border-light dark:border-border-dark py-3">
            <span>{c.name}</span><span className="font-semibold text-balance-owing">{rupees(c.due)}</span>
          </Link>
        ))}
      </div>
    </>
  );
}
