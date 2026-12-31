import { useState } from 'react';
import { Link } from 'react-router-dom';
import { btn, card, field, rupees, send, useBulk } from './shared';

const EMPTY = { name: '', mobile: '', address: '', pay_mode: 'account', opening_due: '' };

export default function Clients() {
  const [clients, error, reload] = useBulk('/clients');
  const [products, productsError] = useBulk('/products');
  const [form, setForm] = useState(EMPTY);
  const [prices, setPrices] = useState({});
  const [message, setMessage] = useState('');
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });

  async function add(e) {
    e.preventDefault();
    try {
      await send('post', '/clients', {
        ...form,
        opening_due: Number(form.opening_due || 0),
        rates: products.filter((p) => prices[p.id]).map((p) => ({ product_id: p.id, rate: Number(prices[p.id]) })),
      });
      setForm(EMPTY); setPrices({}); setMessage(''); reload();
    } catch (err) { setMessage(err.message); }
  }

  return (
    <>
      <form onSubmit={add} className={`${card} grid gap-2 sm:grid-cols-3`}>
        <input className={field} placeholder="Client name" required value={form.name} onChange={set('name')} />
        <input className={field} placeholder="Mobile" value={form.mobile} onChange={set('mobile')} />
        <input className={field} placeholder="Address" value={form.address} onChange={set('address')} />
        <select className={field} value={form.pay_mode} onChange={set('pay_mode')}>
          <option value="account">Usually pays later</option>
          <option value="cash">Usually pays cash</option>
        </select>
        <input className={field} type="number" min="0" step="0.01" placeholder="Old due, if any" value={form.opening_due} onChange={set('opening_due')} />
        <div className="sm:col-span-3">
          <h3 className="font-semibold">Prices for this client</h3>
          <p className="mb-2 text-sm text-muted-light dark:text-muted-dark">Enter the selling price of each product. Leave a box empty if this client does not buy it.</p>
          {products?.map((p) => (
            <label key={p.id} className="flex items-center justify-between gap-3 border-t border-border-light dark:border-border-dark py-2">
              <span>{p.name} <span className="text-sm text-muted-light dark:text-muted-dark">per {p.unit}</span></span>
              <input className={`${field} !w-28`} type="number" min="0.01" step="0.01" placeholder="Price" value={prices[p.id] ?? ''}
                onChange={(e) => setPrices({ ...prices, [p.id]: e.target.value })} />
            </label>
          ))}
        </div>
        <button className={btn} disabled={!products}>Add bulk client</button>
        {(message || error || productsError) && <p className="text-sm text-balance-overdue">{message || error || productsError}</p>}
      </form>
      <div className={card}>
        {clients?.length === 0 && <p className="text-sm">No bulk clients yet. Add the first one above.</p>}
        {clients?.map((c) => (
          <Link key={c.id} to={`/bulk/clients/${c.id}`} className="flex justify-between border-t border-border-light dark:border-border-dark py-3 first:border-0">
            <span>{c.name}{!c.active && ' (closed)'}<span className="ml-2 text-sm text-muted-light dark:text-muted-dark">{c.mobile}</span></span>
            <span className="font-semibold">{rupees(c.due)}</span>
          </Link>
        ))}
      </div>
    </>
  );
}
