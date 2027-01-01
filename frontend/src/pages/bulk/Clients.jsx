import { Link } from 'react-router-dom';
import { card, rupees, useBulk } from './shared';

export default function Clients() {
  const [clients, error] = useBulk('/clients');

  if (error) return <p className="text-balance-overdue">{error}</p>;
  if (!clients) return <p>Loading…</p>;

  return (
    <div className={card}>
      {clients.length === 0 && <p className="text-sm">No bulk clients yet. Use the Add client tab to add one.</p>}
      {clients.map((c) => (
        <Link key={c.id} to={`/bulk/clients/${c.id}`} className="flex justify-between border-t border-border-light dark:border-border-dark py-3 first:border-0">
          <span>{c.name}{!c.active && ' (closed)'}<span className="ml-2 text-sm text-muted-light dark:text-muted-dark">{c.mobile}</span></span>
          <span className="font-semibold">{rupees(c.due)}</span>
        </Link>
      ))}
    </div>
  );
}
