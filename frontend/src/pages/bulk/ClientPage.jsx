import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { btn, btnLight, card, field, monthRange, rupees, send, showDate, td, th, today, useBulk } from './shared';

export default function ClientPage() {
  const { id } = useParams();
  const [month, setMonth] = useState(today().slice(0, 7));
  const [data, error, reload] = useBulk(`/clients/${id}/statement?${monthRange(month)}`);
  const [products] = useBulk('/products');
  const [pay, setPay] = useState({ amount: '', method: 'cash', pay_date: today() });
  const [message, setMessage] = useState('');

  if (error) return <p className="text-balance-overdue">{error}</p>;
  if (!data || !products) return <p>Loading…</p>;
  const { client, rates, bills, payments, brought_forward } = data;

  async function run(action) {
    try { await action(); setMessage(''); reload(); } catch (e) { setMessage(e.message); }
  }
  const saveRate = (productId, value) => run(() =>
    send('put', `/clients/${id}/rates/${productId}`, { rate: value === '' ? null : Number(value) }));
  const addPayment = (e) => {
    e.preventDefault();
    run(async () => {
      await send('post', '/payments', { ...pay, client_id: Number(id), amount: Number(pay.amount) });
      setPay({ ...pay, amount: '' });
    });
  };
  const cancel = (kind, rowId) => window.confirm('Cancel this entry?') && run(() => send('post', `/${kind}/${rowId}/cancel`));
  const setActive = () => run(() => send('put', `/clients/${id}`, {
    name: client.name, mobile: client.mobile ?? '', address: client.address ?? '',
    pay_mode: client.pay_mode, opening_due: client.opening_due, active: !client.active,
  }));

  return (
    <>
      <div className={`${card} flex flex-wrap justify-between gap-2`}>
        <div>
          <p className="hidden print:block font-bold">Sri Sai Esha Dairy Products</p>
          <h2 className="text-xl font-bold">{client.name}</h2>
          <p className="text-sm">{client.mobile} {client.address}</p>
          <button className={`${btnLight} mt-2 print:hidden`} onClick={setActive}>{client.active ? 'Close account' : 'Reopen account'}</button>
        </div>
        <div className="text-right">
          <p className="text-sm">Pending now</p>
          <p className="text-2xl font-bold text-balance-owing">{rupees(client.due)}</p>
        </div>
      </div>
      {message && <p className="text-balance-overdue">{message}</p>}

      <div className={`${card} print:hidden`}>
        <h3 className="font-semibold">This client's prices</h3>
        <p className="mb-2 text-sm text-muted-light dark:text-muted-dark">Used on every bill. Products with an empty box cannot be billed. A change saves when you leave the box.</p>
        <table className="w-full">
          <thead><tr><th className={th}>Product</th><th className={th}>Unit</th><th className={th}>Price</th></tr></thead>
          <tbody>
            {products.map((p) => {
              const current = rates.find((r) => r.product_id === p.id)?.rate ?? '';
              return (
                <tr key={p.id}>
                  <td className={td}>{p.name}</td>
                  <td className={td}>per {p.unit}</td>
                  <td className={td}><input key={current} type="number" min="0" step="0.01" className={`${field} !w-28`} defaultValue={current}
                    onBlur={(e) => e.target.value !== String(current) && saveRate(p.id, e.target.value)} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <form onSubmit={addPayment} className={`${card} flex flex-wrap items-center gap-2 print:hidden`}>
        <h3 className="w-full font-semibold">Record a payment</h3>
        <input className={`${field} !w-32`} type="number" min="0.01" step="0.01" placeholder="Amount" required value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} />
        <select className={`${field} !w-28`} value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>
          <option value="cash">Cash</option><option value="upi">UPI</option><option value="bank">Bank</option>
        </select>
        <input className={`${field} !w-44`} type="date" required value={pay.pay_date} onChange={(e) => setPay({ ...pay, pay_date: e.target.value })} />
        <button className={btn}>Save payment</button>
      </form>

      <div className={card}>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h3 className="font-semibold">Statement · {month}</h3>
          <input type="month" className={`${field} ml-auto !w-48 print:hidden`} value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
          <button className={`${btnLight} print:hidden`} onClick={() => window.print()}>Print / save PDF</button>
        </div>
        <p className="mb-2">Balance brought forward: <b>{rupees(brought_forward)}</b></p>
        <table className="w-full">
          <thead><tr><th className={th}>Date</th><th className={th}>Details</th><th className={th}>Amount</th><th className="print:hidden"></th></tr></thead>
          <tbody>
            {bills.map((b) => (
              <tr key={'b' + b.id} className={b.cancelled ? 'line-through opacity-50' : ''}>
                <td className={td}>{showDate(b.bill_date)}</td>
                <td className={td}>Bill B-{b.id} ({b.pay_mode === 'cash' ? 'cash paid' : 'on account'})
                  {b.items.map((i, n) => <div key={n} className="text-sm">{i.name}: {i.quantity} {i.unit} × {rupees(i.rate)}</div>)}</td>
                <td className={td}>{rupees(b.total)}</td>
                <td className={`${td} print:hidden`}>{!b.cancelled && <button className={btnLight} onClick={() => cancel('bills', b.id)}>Cancel</button>}</td>
              </tr>
            ))}
            {payments.map((p) => (
              <tr key={'p' + p.id} className={p.cancelled ? 'line-through opacity-50' : ''}>
                <td className={td}>{showDate(p.pay_date)}</td>
                <td className={td}>Payment received ({p.method})</td>
                <td className={td}>− {rupees(p.amount)}</td>
                <td className={`${td} print:hidden`}>{!p.cancelled && <button className={btnLight} onClick={() => cancel('payments', p.id)}>Cancel</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {bills.length === 0 && payments.length === 0 && <p className="text-sm">No entries this month.</p>}
      </div>
    </>
  );
}
