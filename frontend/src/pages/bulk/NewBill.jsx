import { useState } from 'react';
import { btn, card, field, rupees, send, td, th, today, useBulk } from './shared';

export default function NewBill() {
  const [clients, clientsError] = useBulk('/clients');
  const [products, productsError] = useBulk('/products');
  const [clientId, setClientId] = useState('');
  const [rates, setRates] = useState(null); // null until this client's rates arrive
  const [qty, setQty] = useState({});
  const [override, setOverride] = useState({});
  const [payMode, setPayMode] = useState('account');
  const [date, setDate] = useState(today());
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function chooseClient(id) {
    setClientId(id); setRates(null); setQty({}); setOverride({}); setMessage('');
    if (!id) return;
    setPayMode(clients.find((c) => c.id === Number(id)).pay_mode);
    try {
      const list = await send('get', `/clients/${id}/rates`);
      setRates(Object.fromEntries(list.map((r) => [r.product_id, r.rate])));
    } catch (e) { setMessage(e.message); }
  }

  if (clientsError || productsError) return <p className="text-balance-overdue">{clientsError || productsError}</p>;
  if (!clients || !products) return <p>Loading…</p>;
  const rateOf = (p) => override[p.id] ?? rates?.[p.id] ?? p.price;
  const lines = products.filter((p) => Number(qty[p.id]) > 0);
  const total = lines.reduce((t, p) => t + Math.round(Number(qty[p.id]) * Number(rateOf(p)) * 100), 0) / 100;

  async function save() {
    setBusy(true);
    try {
      const { id } = await send('post', '/bills', {
        client_id: Number(clientId), bill_date: date, pay_mode: payMode,
        items: lines.map((p) => ({ product_id: p.id, quantity: Number(qty[p.id]), rate: Number(rateOf(p)) })),
      });
      setMessage(`Bill B-${id} saved: ${rupees(total)}`);
      setQty({}); setOverride({});
    } catch (e) { setMessage(e.message); }
    setBusy(false);
  }

  return (
    <div className={`${card} space-y-3`}>
      <div className="grid gap-3 sm:grid-cols-3">
        <select className={field} value={clientId} onChange={(e) => chooseClient(e.target.value)}>
          <option value="">Choose client</option>
          {clients.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <input type="date" className={field} value={date} onChange={(e) => setDate(e.target.value)} />
        <select className={field} value={payMode} onChange={(e) => setPayMode(e.target.value)}>
          <option value="account">On account (pay later)</option>
          <option value="cash">Cash paid now</option>
        </select>
      </div>
      {rates && (
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead><tr><th className={th}>Product</th><th className={th}>Rate</th><th className={th}>Quantity</th><th className={th}>Amount</th></tr></thead>
            <tbody>
              {products.map((p) => (
                <tr key={p.id}>
                  <td className={td}>{p.name}{rates[p.id] !== undefined && <span className="ml-1 text-xs text-brand-400">special</span>}</td>
                  <td className={td}><input type="number" min="0" step="0.01" className={`${field} !w-24`} value={rateOf(p)} onChange={(e) => setOverride({ ...override, [p.id]: e.target.value })} /></td>
                  <td className={td}><input type="number" min="0" step="0.01" className={`${field} !w-24`} value={qty[p.id] ?? ''} onChange={(e) => setQty({ ...qty, [p.id]: e.target.value })} /> <span className="text-sm">{p.unit}</span></td>
                  <td className={td}>{Number(qty[p.id]) > 0 ? rupees(qty[p.id] * rateOf(p)) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex items-center justify-between">
        <span className="text-xl font-bold">Total {rupees(total)}</span>
        <button className={btn} disabled={busy || !rates || !date || lines.length === 0} onClick={save}>Save bill</button>
      </div>
      {message && <p className="font-medium text-brand-500 dark:text-brand-400">{message}</p>}
    </div>
  );
}
