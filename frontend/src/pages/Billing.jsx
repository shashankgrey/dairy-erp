import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Search, Plus, Minus, X, User, UserRound, History, CheckCircle2, AlertCircle, RefreshCw, Trash2, ChevronDown, Undo2, ShoppingBasket } from 'lucide-react';
import api from '../lib/api';
import ConfirmDialog from '../components/ConfirmDialog';
import { useApiResource } from '../hooks/useApiResource';

function todayStr() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const round2 = (n) => Math.round(n * 100) / 100;
const UNDO_MS = 10 * 60 * 1000; // must match the backend's undo window

function emojiFor(p) {
  const t = `${p.name} ${p.category || ''}`.toLowerCase();
  if (/paneer|cheese/.test(t)) return '🧀';
  if (/ghee|butter|makhan/.test(t)) return '🧈';
  if (/curd|dahi|yogurt|yoghurt/.test(t)) return '🍶';
  if (/lassi|buttermilk|chaas|shake/.test(t)) return '🥤';
  if (/milk|doodh/.test(t)) return '🥛';
  if (/ice|kulfi/.test(t)) return '🍨';
  if (/sweet|peda|barfi|mithai|khoa|khova/.test(t)) return '🍬';
  if (/egg/.test(t)) return '🥚';
  return '📦';
}

// How a product is sold, from its unit:
//   'volume' (litre) -> picked as 100 / 250 / 500 ml or 1 L
//   'weight' (kg)    -> picked as 100 / 250 / 500 g or 1 kg
//   'count'  (packet, piece, glass...) -> 1 per tap
// Quantities are always stored in the product's own unit (L or kg),
// so 250 ml is saved as 0.25 litre and priced correctly.
function kindFor(unit) {
  const u = (unit || '').trim().toLowerCase();
  if (/^(l|lt|ltr|ltrs|litre|litres|liter|liters)$/.test(u)) return 'volume';
  if (/^(kg|kgs|kilo|kilos|kilogram|kilograms)$/.test(u)) return 'weight';
  return 'count';
}

// Size buttons in the picker: milk & other litre items in 250 ml steps,
// kg items from 100 g.
function presetsFor(unit) {
  return kindFor(unit) === 'volume' ? [0.25, 0.5, 0.75, 1] : [0.1, 0.25, 0.5, 1];
}
const AMOUNT_PRESETS = [10, 20, 50, 100]; // "₹10 of curd", "₹20 of paneer"...

// Selling by amount: "₹10 of curd" at ₹80/kg. Quantities are kept to
// 0.01 kg/L, so we look for the quantity (within a few grams, or 2% on
// big amounts) and
// per-unit price (within a few paise of the usual rate) that come to
// EXACTLY the amount asked, rounded in whole paise the way the database
// rounds. Amounts too small to sell fairly (price off by more than 15%)
// return null and their button is greyed out.
function fromAmount(amount, rate) {
  const A = Math.round(Number(amount) * 100); // paise
  if (!(A > 0) || !(rate > 0)) return null;
  const q0 = Math.round((A / 100 / rate) * 100); // quantity in hundredths
  const reach = Math.max(5, Math.round(q0 * 0.02)); // a few grams, or up to 2% on big amounts
  let best = null; // exact match, closest to the usual rate
  let near = null; // otherwise: off by the fewest paise
  for (let dq = -reach; dq <= reach; dq += 1) {
    const qi = q0 + dq;
    if (qi < 1) continue;
    const ideal = (A * 100) / qi; // price in paise that would be exact
    for (const pi of [Math.floor(ideal), Math.ceil(ideal), Math.floor(ideal) - 1, Math.ceil(ideal) + 1]) {
      if (pi <= 0) continue;
      const shift = Math.abs(pi / 100 - rate) / rate;
      const off = Math.abs(Math.round((qi * pi) / 100) - A);
      const c = { qty: qi / 100, price: pi / 100, shift, off };
      if (off === 0 && (!best || shift < best.shift)) best = c;
      if (!near || off < near.off || (off === near.off && shift < near.shift)) near = c;
    }
  }
  const pick = best || near;
  if (!pick || pick.shift > 0.15) return null; // too small to sell fairly
  return { qty: pick.qty, price: pick.price };
}
const OTHERS = 'Others'; // Billing chip for special / temporary items

// 0.25 litre -> "250 ml", 1.5 kg -> "1.5 kg", 2 packet -> "2 packet"
function qtyLabel(q, unit) {
  const kind = kindFor(unit);
  const n = round2(Number(q));
  if (kind === 'count') return `${n} ${unit}`;
  const big = kind === 'volume' ? 'L' : 'kg';
  const small = kind === 'volume' ? 'ml' : 'g';
  return n < 1 ? `${Math.round(n * 1000)} ${small}` : `${n} ${big}`;
}

// Default +/- step on the bill: 1 for packets, 250 ml / g otherwise
// (replaced by whatever size the owner last picked for that product).
function stepFor(unit) {
  return kindFor(unit) === 'count' ? 1 : 0.25;
}

function TileSkeleton() {
  return (
    <div className="grid grid-cols-2 @md:grid-cols-3 @2xl:grid-cols-4 gap-3">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="h-32 rounded-xl bg-border-light dark:bg-border-dark animate-pulse" />
      ))}
    </div>
  );
}

export default function Billing() {
  const [customer, setCustomer] = useState(null);
  const [walkIn, setWalkIn] = useState(false);
  const [walkInName, setWalkInName] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');

  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All');
  const [basket, setBasket] = useState({}); // { [productId]: quantity }
  const [date, setDate] = useState(todayStr());
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null); // { ok, text }
  const [lastBillLoading, setLastBillLoading] = useState(false);
  const [lastSaved, setLastSaved] = useState(null); // { ids, basket, customer, walkInName, total, at }
  const [undoing, setUndoing] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [picker, setPicker] = useState(null); // product whose size picker is open
  const [customQty, setCustomQty] = useState('');
  const [steps, setSteps] = useState({}); // { [productId]: last size picked }
  const [prices, setPrices] = useState({}); // { [productId]: price typed for this bill (bulk rate, special item) }
  const [editingPrice, setEditingPrice] = useState(null); // product id whose price box is open
  const [priceDraft, setPriceDraft] = useState('');
  const [amounts, setAmounts] = useState({}); // { [productId]: ₹ amount } for lines sold by amount
  const [amountDrafts, setAmountDrafts] = useState({}); // what's being typed in a line's ₹ box
  const [customAmount, setCustomAmount] = useState('');
  // "Others": loose items (bread, biscuits...) entered only as rupee amounts.
  const [otherAmounts, setOtherAmounts] = useState([]); // e.g. [40, 20]
  const [otherNote, setOtherNote] = useState('');
  const [othersOpen, setOthersOpen] = useState(false);
  const [otherDraft, setOtherDraft] = useState('');

  function openPriceEdit(p) {
    setPriceDraft(String(prices[p.id] ?? Number(p.default_price)));
    setEditingPrice(p.id);
  }

  // Keeps the typed price (Enter, tapping away, or Done).
  function commitPrice() {
    const id = editingPrice;
    const v = round2(Number(priceDraft));
    if (id != null && Number.isFinite(v) && v > 0) setPrices((pr) => ({ ...pr, [id]: v }));
    setEditingPrice(null);
  }
  const pickerRef = useRef(null);

  // ---------- data ----------
  const fetchProducts = useCallback(async () => {
    const { data } = await api.get('/products', { params: { status: 'active' } });
    return data;
  }, []);
  const { data: productData, loading: productsLoading, error: productsError, reload: reloadProducts } = useApiResource(fetchProducts, { cacheKey: 'billing-products' });
  // Old "special item" products are no longer shown; Others is just an amount now.
  const products = useMemo(() => (productData ?? []).filter((p) => (p.status || 'active') === 'active' && !p.is_other), [productData]);
  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  // All active customers are loaded once and kept on the device, so the
  // picker opens and searches instantly, even while the server wakes up.
  // The list refreshes quietly in the background.
  const fetchCustomers = useCallback(async () => {
    const { data } = await api.get('/customers', {
      params: { status: 'active', sortBy: 'customer_code', sortOrder: 'asc', limit: 1000 },
    });
    return data.data;
  }, []);
  const { data: customerData, loading: customersLoading, error: customersError, reload: reloadCustomers } = useApiResource(fetchCustomers, { cacheKey: 'billing-customers-all' });
  const customerList = useMemo(() => {
    const all = customerData ?? [];
    const q = customerSearch.trim().toLowerCase();
    if (!q) return all.slice(0, 50);
    const exactNo = /^\d+$/.test(q) ? String(Number(q)) : null;
    const hits = all.filter((c) => (c.full_name || '').toLowerCase().includes(q)
      || (c.mobile_number || '').includes(q)
      || String(c.customer_code || '').toLowerCase().includes(exactNo ?? q));
    if (exactNo) hits.sort((a, b) => (String(b.customer_code) === exactNo) - (String(a.customer_code) === exactNo));
    return hits.slice(0, 50);
  }, [customerData, customerSearch]);
  // Only say "Loading" when there is nothing saved on the device yet.
  const showCustomersLoading = customersLoading && !customerData;

  // Coming back to the screen after the tablet slept: refresh quietly.
  useEffect(() => {
    let hiddenAt = 0;
    function onVis() {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      if (Date.now() - hiddenAt > 60 * 1000) reloadCustomers();
    }
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [reloadCustomers]);

  const fetchToday = useCallback(async () => {
    const { data } = await api.get('/purchases', { params: { date: todayStr() } });
    return data;
  }, []);
  const { data: todayData, reload: reloadToday } = useApiResource(fetchToday);
  const todayTotal = (todayData ?? []).reduce((s, e) => s + Number(e.total_amount || 0), 0);
  const todayCustomers = new Set((todayData ?? []).map((e) => e.customer_name)).size;

  const categories = useMemo(() => {
    const set = new Set(products.map((p) => p.category).filter(Boolean));
    return ['All', ...[...set].sort(), OTHERS];
  }, [products]);

  const visibleProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter(
      (p) => (category === 'All' || p.category === category)
        && (!q || p.name.toLowerCase().includes(q))
    );
  }, [products, search, category]);

  // close the customer dropdown when tapping outside it
  useEffect(() => {
    function onDown(e) {
      if (pickerRef.current && !pickerRef.current.contains(e.target)) setPickerOpen(false);
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, []);

  // ---------- basket ----------
  const lines = Object.entries(basket)
    .map(([id, qty]) => ({ product: productById.get(Number(id)), qty }))
    .filter((l) => l.product);
  // Any item can be given a different price on this bill (e.g. a bulk rate);
  // otherwise its set price is used. The set price itself never changes.
  const priceOf = (p) => (prices[p.id] != null ? prices[p.id] : Number(p.default_price));
  // A line's total rounded to the paisa exactly as the database stores it,
  // so the screen, the saved bill and the customer's balance always agree.
  const lineTotal = (p, qty) => Math.round((Math.round(qty * 100) * Math.round(priceOf(p) * 100)) / 100) / 100;
  const othersTotal = round2(otherAmounts.reduce((s, a) => s + a, 0));
  const total = round2(lines.reduce((s, l) => s + lineTotal(l.product, l.qty), 0) + othersTotal);
  const itemCount = lines.length + (othersTotal > 0 ? 1 : 0);
  const showOthersTile = (category === 'All' || category === OTHERS)
    && (!search.trim() || OTHERS.toLowerCase().includes(search.trim().toLowerCase()));

  function openOthers() {
    setMessage(null);
    setOtherDraft('');
    setOthersOpen(true);
  }

  function addOther(value) {
    const a = round2(Number(value));
    if (!(a > 0)) return;
    setOtherAmounts((list) => [...list, a]);
    setOtherDraft('');
  }

  function clearOthers() {
    setOtherAmounts([]);
    setOtherNote('');
  }

  function leaveAmountMode(id) {
    if (amounts[id] == null) return;
    setAmounts(({ [id]: _a, ...rest }) => rest);
    setPrices(({ [id]: _p, ...rest }) => rest);
  }

  // Sell a line by amount (₹). 0 removes it.
  function setAmount(p, amount) {
    const A = Math.round(Number(amount) * 100) / 100;
    if (!(A > 0)) {
      setBasket(({ [p.id]: _q, ...rest }) => rest);
      setAmounts(({ [p.id]: _a, ...rest }) => rest);
      setPrices(({ [p.id]: _p, ...rest }) => rest);
      return;
    }
    const res = fromAmount(A, Number(p.default_price));
    if (!res) {
      setMessage({ ok: false, text: `${money(A)} is too small for ${p.name} (₹${p.default_price} / ${p.unit}).` });
      return;
    }
    if (!p.is_other && res.qty > Number(p.available_stock)) {
      setMessage({ ok: false, text: `Only ${qtyLabel(p.available_stock, p.unit)} of ${p.name} in stock (worth ${money(Number(p.available_stock) * Number(p.default_price))}).` });
      return;
    }
    setMessage(null);
    setBasket((b) => ({ ...b, [p.id]: res.qty }));
    setPrices((pr) => ({ ...pr, [p.id]: res.price }));
    setAmounts((am) => ({ ...am, [p.id]: A }));
  }

  // Adds ₹ to a line, whether it was added by amount or by quantity.
  function addAmount(p, delta) {
    const current = amounts[p.id] ?? (basket[p.id] ? round2(basket[p.id] * priceOf(p)) : 0);
    setAmount(p, current + delta);
  }

  function commitAmountDraft(p) {
    const draft = amountDrafts[p.id];
    if (draft == null) return;
    setAmountDrafts(({ [p.id]: _d, ...rest }) => rest);
    setAmount(p, Number(draft));
  }

  function setQty(product, qty) {
    leaveAmountMode(product.id);
    const max = product.is_other ? Infinity : Number(product.available_stock);
    let q = round2(Number(qty));
    if (!Number.isFinite(q) || q <= 0) {
      setBasket((b) => {
        const { [product.id]: _removed, ...rest } = b;
        return rest;
      });
      return;
    }
    if (q > max) {
      q = max;
      setMessage({ ok: false, text: `Only ${max} ${product.unit} of ${product.name} in stock` });
    }
    if (q <= 0) return;
    setBasket((b) => ({ ...b, [product.id]: q }));
  }

  const stepOf = (p) => steps[p.id] ?? stepFor(p.unit);

  // Tapping a tile: packets go straight in, litres / kg open the size picker.
  function tapProduct(p) {
    setMessage(null);
    if (kindFor(p.unit) === 'count') {
      add(p, 1);
      return;
    }
    setCustomQty('');
    setCustomAmount('');
    setPicker(p);
  }

  function pickAmount(p, amount) {
    addAmount(p, amount);
    setPicker(null);
  }

  function addCustomAmount(e) {
    e?.preventDefault();
    const n = Number(customAmount);
    if (!picker || !(n > 0)) return;
    addAmount(picker, n);
    setPicker(null);
  }

  function pickSize(p, size) {
    add(p, size);
    setSteps((st) => ({ ...st, [p.id]: size }));
    setPicker(null);
  }

  function addCustom(e) {
    e?.preventDefault();
    const n = round2(Number(customQty));
    if (!picker || !Number.isFinite(n) || n <= 0) return;
    add(picker, n);
    setPicker(null);
  }

  function add(product, delta) {
    const current = basket[product.id] || 0;
    setMessage(null);
    setQty(product, current + delta);
  }

  function clearBill() {
    setBasket({});
    setPrices({});
    setAmounts({});
    clearOthers();
    setMessage(null);
  }

  function pickCustomer(c) {
    setCustomer(c);
    setWalkIn(false);
    setPickerOpen(false);
    setCustomerSearch('');
    setMessage(null);
  }

  async function sameAsLast() {
    if (!customer) return;
    setLastBillLoading(true);
    setMessage(null);
    try {
      const { data } = await api.get('/purchases/last-bill', { params: { customer_id: customer.id, before: date } });
      if (!data.date || data.items.length === 0) {
        setMessage({ ok: false, text: `${customer.full_name} has no earlier purchases to copy.` });
        return;
      }
      const next = {};
      let skipped = 0;
      for (const it of data.items) {
        const p = productById.get(it.product_id);
        if (!p || (!p.is_other && Number(p.available_stock) <= 0)) { skipped += 1; continue; }
        next[p.id] = p.is_other ? Number(it.quantity) : Math.min(Number(it.quantity), Number(p.available_stock));
      }
      setBasket(next);
      setPrices({});
      setAmounts({});
      const when = new Date(`${data.date}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
      setMessage({
        ok: true,
        text: `Copied ${when}'s items.${skipped ? ` ${skipped} item(s) skipped (out of stock or removed).` : ''} Adjust and save.`,
      });
    } catch (err) {
      setMessage({ ok: false, text: err.response?.data?.error || 'Could not load the last bill.' });
    } finally {
      setLastBillLoading(false);
    }
  }

  // A walk-in buyer needs no name: it is saved as "Walk-in customer".
  const canSave = !saving && itemCount > 0 && (customer || walkIn);

  const save = useCallback(async () => {
    if (!canSave) return;
    setSaving(true);
    setMessage(null);
    try {
      const { data } = await api.post('/purchases/bill', {
        customer_id: customer ? customer.id : null,
        walk_in_customer_name: customer ? null : walkInName.trim() || 'Walk-in customer',
        purchase_date: date,
        items: lines.map((l) => ({
          product_id: l.product.id,
          quantity: l.qty,
          ...(prices[l.product.id] != null && prices[l.product.id] !== Number(l.product.default_price) ? { unit_price: prices[l.product.id] } : {}),
        })),
        ...(othersTotal > 0 ? { others_amount: othersTotal, others_note: otherNote.trim() || null } : {}),
      });
      setMessage({
        ok: true,
        text: customer
          ? `Saved ${money(data.total)} to ${data.customer_name}'s account. They now owe ${money(data.outstanding_balance)}.${data.sms_queued ? ' An SMS will go to them in 10 minutes.' : ''}`
          : `Saved ${money(data.total)} for ${data.customer_name}.`,
      });
      if (customer && data.outstanding_balance != null) {
        setCustomer((c) => ({ ...c, outstanding_balance: data.outstanding_balance }));
      }
      setLastSaved({ ids: data.purchase_ids, basket, prices, amounts, otherAmounts, otherNote, customer, walkInName: walkInName.trim(), total: data.total, name: data.customer_name, at: Date.now() });
      setBasket({});
      setPrices({});
      setAmounts({});
      clearOthers();
      reloadProducts();
      reloadToday();
      reloadCustomers();
    } catch (err) {
      setMessage({ ok: false, text: err.response?.data?.error || 'Could not save the bill. Nothing was recorded.' });
    } finally {
      setSaving(false);
    }
  }, [canSave, customer, walkInName, date, lines, basket, prices, amounts, othersTotal, otherAmounts, otherNote, reloadProducts, reloadToday, reloadCustomers]);

  // Hide the Undo button once the undo window has passed.
  useEffect(() => {
    if (!lastSaved) return undefined;
    const t = setTimeout(() => setLastSaved(null), Math.max(0, lastSaved.at + UNDO_MS - Date.now()));
    return () => clearTimeout(t);
  }, [lastSaved]);

  // Takes the just-saved bill back off the account and puts its items
  // back on screen, so the owner can fix the mistake and save again.
  async function undoLast() {
    setConfirmUndo(false);
    if (!lastSaved) return;
    setUndoing(true);
    try {
      const { data } = await api.post('/purchases/bill/undo', { purchase_ids: lastSaved.ids });
      if (lastSaved.customer) {
        setCustomer({ ...lastSaved.customer, outstanding_balance: data.outstanding_balance ?? lastSaved.customer.outstanding_balance });
        setWalkIn(false);
      } else {
        setCustomer(null);
        setWalkIn(true);
        setWalkInName(lastSaved.walkInName);
      }
      setBasket(lastSaved.basket);
      setPrices(lastSaved.prices || {});
      setAmounts(lastSaved.amounts || {});
      setOtherAmounts(lastSaved.otherAmounts || []);
      setOtherNote(lastSaved.otherNote || '');
      setMessage({ ok: true, text: `Undone. ${money(lastSaved.total)} was taken off ${lastSaved.name}'s account. The items are back below if you want to fix and save again.` });
      setLastSaved(null);
      reloadProducts();
      reloadToday();
      reloadCustomers();
    } catch (err) {
      setMessage({ ok: false, text: err.response?.data?.error || 'Could not undo the bill.' });
      setLastSaved(null);
    } finally {
      setUndoing(false);
    }
  }

  // Esc closes the Others box.
  useEffect(() => {
    if (!othersOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOthersOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [othersOpen]);

  // Esc closes the size picker.
  useEffect(() => {
    if (!picker) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setPicker(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picker]);

  // F5 = save, like the "Complete Sale (F5)" button in the design
  useEffect(() => {
    function onKey(e) {
      if (e.key === 'F5') {
        e.preventDefault();
        save();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [save]);

  const cardCls = 'bg-surface-light dark:bg-surface-dark border border-border-light dark:border-border-dark rounded-xl';

  // ---------- UI ----------
  return (
    <div className="space-y-4 pb-24 md:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">Billing</h1>
          <p className="text-sm text-muted-light dark:text-muted-dark">Pick a customer, tap what they bought, save.</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {lastSaved && (
            <button
              onClick={() => setConfirmUndo(true)}
              disabled={undoing}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-red-300 dark:border-red-500/40 text-red-700 dark:text-red-400 text-sm font-medium hover:bg-red-50 dark:hover:bg-red-500/10 disabled:opacity-60"
              title={`Undo ${lastSaved.name}'s bill of ${money(lastSaved.total)}`}
            >
              <Undo2 size={16} /> {undoing ? 'Undoing…' : 'Undo last bill'}
            </button>
          )}
          <input
            type="date"
            value={date}
            max={todayStr()}
            onChange={(e) => setDate(e.target.value || todayStr())}
            className="px-3 py-2 rounded-lg border border-border-light dark:border-border-dark bg-surface-light dark:bg-surface-dark text-sm"
            aria-label="Bill date"
          />
        </div>
      </div>

      <div className="grid md:grid-cols-[minmax(0,1fr)_300px] lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_380px] gap-4 items-start">
        {/* ---------------- LEFT: customer + products ---------------- */}
        <div className="space-y-4 min-w-0 @container">
          {/* customer picker */}
          <div className={`${cardCls} p-3`} ref={pickerRef}>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setPickerOpen((o) => !o)}
                className="flex-[1_1_240px] flex items-center justify-between gap-3 px-4 py-3 rounded-lg border border-border-light dark:border-border-dark hover:border-brand-500 text-left"
              >
                <span className="flex items-center gap-3 min-w-0">
                  <span className="w-9 h-9 shrink-0 rounded-full bg-brand-500 text-white flex items-center justify-center font-semibold">
                    {customer ? customer.full_name[0].toUpperCase() : <User size={18} />}
                  </span>
                  <span className="min-w-0">
                    <span className="block font-semibold truncate">
                      {customer ? customer.full_name : walkIn ? 'Walk-in customer' : 'Select customer'}
                    </span>
                    <span className="block text-xs text-muted-light dark:text-muted-dark">
                      {customer
                        ? `No. ${customer.customer_code} · Owes ${money(customer.outstanding_balance)}`
                        : 'Tap here to choose a regular customer'}
                    </span>
                  </span>
                </span>
                <ChevronDown size={18} className="shrink-0" />
              </button>

              <button
                onClick={() => { setWalkIn(true); setCustomer(null); setPickerOpen(false); setMessage(null); }}
                className={`px-4 py-3 rounded-lg border text-sm font-medium flex items-center gap-2 ${
                  walkIn && !customer
                    ? 'border-brand-500 bg-brand-50 dark:bg-brand-500/10 text-brand-500 dark:text-brand-400'
                    : 'border-border-light dark:border-border-dark hover:border-brand-500'
                }`}
              >
                <UserRound size={16} /> Walk-in
              </button>

              {customer && (
                <button
                  onClick={sameAsLast}
                  disabled={lastBillLoading}
                  className="px-4 py-3 rounded-lg border border-border-light dark:border-border-dark hover:border-brand-500 text-sm font-medium flex items-center gap-2 disabled:opacity-60"
                >
                  <History size={16} /> {lastBillLoading ? 'Loading…' : 'Same as last time'}
                </button>
              )}
            </div>

            {walkIn && !customer && (
              <input
                value={walkInName}
                onChange={(e) => setWalkInName(e.target.value)}
                placeholder="Name (optional)"
                className="mt-3 w-full px-3 py-2.5 rounded-lg border border-border-light dark:border-border-dark bg-transparent"
              />
            )}

            {pickerOpen && (
              <div className="mt-3 border border-border-light dark:border-border-dark rounded-lg overflow-hidden">
                <div className="p-2 border-b border-border-light dark:border-border-dark relative">
                  <Search size={16} className="absolute left-5 top-1/2 -translate-y-1/2 text-muted-light dark:text-muted-dark" />
                  <input
                    autoFocus
                    value={customerSearch}
                    onChange={(e) => setCustomerSearch(e.target.value)}
                    onKeyDown={(e) => {
                      // Enter picks the top match: type "10", press Enter.
                      if (e.key === 'Enter' && customerList.length) {
                        e.preventDefault();
                        pickCustomer(customerList[0]);
                      }
                    }}
                    placeholder="Type customer number or name"
                    className="w-full pl-9 pr-3 py-2 rounded-md bg-transparent outline-none"
                  />
                </div>
                <div className="max-h-64 overflow-y-auto">
                  {showCustomersLoading && <p className="p-4 text-sm text-muted-light dark:text-muted-dark">Loading customers…</p>}
                  {customersError && !customerData && <p className="p-4 text-sm text-red-600">{customersError}</p>}
                  {!showCustomersLoading && !(customersError && !customerData) && customerList.length === 0 && (
                    <p className="p-4 text-sm text-muted-light dark:text-muted-dark">No customers found.</p>
                  )}
                  {customerList.map((c) => (
                    <button
                      key={c.id}
                      onClick={() => pickCustomer(c)}
                      className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-brand-50 dark:hover:bg-white/5 border-b last:border-0 border-border-light dark:border-border-dark"
                    >
                      <span className="flex items-center gap-3 min-w-0">
                        <span className="shrink-0 min-w-10 px-2 py-1 rounded-md bg-brand-50 dark:bg-brand-500/10 text-brand-500 dark:text-brand-400 text-sm font-bold text-center">{c.customer_code}</span>
                        <span className="font-medium truncate">{c.full_name}</span>
                      </span>
                      <span className="text-xs text-muted-light dark:text-muted-dark shrink-0">
                        {Number(c.outstanding_balance) > 0 ? `Owes ${money(c.outstanding_balance)}` : 'Clear'}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* search + categories */}
          <div className="space-y-3">
            <div className="relative">
              <Search size={18} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-muted-light dark:text-muted-dark" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search products…"
                className="w-full pl-10 pr-10 py-3 rounded-xl border border-border-light dark:border-border-dark bg-surface-light dark:bg-surface-dark"
              />
              {search && (
                <button onClick={() => setSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2" aria-label="Clear search">
                  <X size={18} />
                </button>
              )}
            </div>

            {categories.length > 1 && (
              <div className="flex gap-2 overflow-x-auto pb-1">
                {categories.map((c) => (
                  <button
                    key={c}
                    onClick={() => setCategory(c)}
                    className={`px-4 py-2 rounded-full text-sm font-medium whitespace-nowrap border ${
                      category === c
                        ? 'bg-brand-500 border-brand-500 text-white'
                        : 'border-border-light dark:border-border-dark hover:border-brand-500'
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* product tiles */}
          {productsLoading && !productData ? (
            <TileSkeleton />
          ) : productsError ? (
            <div className={`${cardCls} p-6 flex items-center justify-between gap-3 text-red-600`}>
              <span className="flex items-center gap-2"><AlertCircle size={18} /> {productsError}</span>
              <button onClick={reloadProducts} className="flex items-center gap-1 text-sm font-medium"><RefreshCw size={14} /> Retry</button>
            </div>
          ) : visibleProducts.length === 0 && !showOthersTile ? (
            <div className={`${cardCls} p-10 text-center text-muted-light dark:text-muted-dark`}>No products match.</div>
          ) : (
            <div className="grid grid-cols-2 @md:grid-cols-3 @2xl:grid-cols-4 gap-3">
              {showOthersTile && (
                <button
                  onClick={openOthers}
                  className={`relative text-left p-3 rounded-xl border border-dashed transition active:scale-[0.97] ${
                    othersTotal > 0
                      ? 'border-brand-500 bg-brand-50 dark:bg-brand-500/10'
                      : 'border-brand-500/60 bg-surface-light dark:bg-surface-dark hover:border-brand-500'
                  }`}
                >
                  {othersTotal > 0 && (
                    <span className="absolute top-2 right-2 min-w-6 h-6 px-1.5 rounded-full bg-brand-500 text-white text-xs font-bold flex items-center justify-center">
                      {money(othersTotal)}
                    </span>
                  )}
                  <span className="text-4xl block mb-2">🛍️</span>
                  <span className="block font-semibold leading-tight">Others</span>
                  <span className="block text-sm text-brand-500 dark:text-brand-400 font-medium">Bread, biscuits…</span>
                  <span className="block text-xs mt-0.5 text-muted-light dark:text-muted-dark">Type the amount</span>
                </button>
              )}
              {category !== OTHERS && visibleProducts.map((p) => {
                const qty = basket[p.id] || 0;
                const out = !p.is_other && Number(p.available_stock) <= 0;
                return (
                  <button
                    key={p.id}
                    disabled={out}
                    onClick={() => tapProduct(p)}
                    className={`relative text-left p-3 rounded-xl border transition active:scale-[0.97] ${
                      qty > 0
                        ? 'border-brand-500 bg-brand-50 dark:bg-brand-500/10'
                        : 'border-border-light dark:border-border-dark bg-surface-light dark:bg-surface-dark hover:border-brand-500'
                    } ${out ? 'opacity-50 cursor-not-allowed' : ''}`}
                  >
                    {qty > 0 && (
                      <span className="absolute top-2 right-2 min-w-6 h-6 px-1.5 rounded-full bg-brand-500 text-white text-xs font-bold flex items-center justify-center">
                        {qtyLabel(qty, p.unit)}
                      </span>
                    )}
                    <span className="text-4xl block mb-2">{emojiFor(p)}</span>
                    <span className="block font-semibold leading-tight truncate">{p.name}</span>
                    <span className="block text-sm text-brand-500 dark:text-brand-400 font-medium">
                      {money(p.default_price)} / {p.unit}
                    </span>
                    <span className={`block text-xs mt-0.5 ${out ? 'text-red-600' : 'text-muted-light dark:text-muted-dark'}`}>
                      {p.is_other ? 'Special item' : out ? 'Out of stock' : `${Number(p.available_stock)} ${p.unit} left`}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* ---------------- RIGHT: current bill ---------------- */}
        <aside className={`${cardCls} md:sticky md:top-20 flex flex-col overflow-hidden`}>
          <div className="px-4 py-3 border-b border-border-light dark:border-border-dark flex items-center justify-between">
            <h2 className="font-semibold">Current Bill</h2>
            {itemCount > 0 && (
              <button onClick={clearBill} className="text-sm text-red-600 flex items-center gap-1">
                <Trash2 size={14} /> Clear
              </button>
            )}
          </div>

          <div className="max-h-[42vh] md:max-h-[calc(100vh-24rem)] md:min-h-32 overflow-y-auto">
            {othersTotal > 0 && (
              <div className="px-4 py-3 border-b border-border-light dark:border-border-dark">
                <div className="flex items-start justify-between gap-2">
                  <button onClick={openOthers} className="min-w-0 text-left">
                    <p className="font-medium truncate">🛍️ Others{otherNote.trim() ? ` (${otherNote.trim()})` : ''}</p>
                    <p className="text-xs text-brand-500 dark:text-brand-400 underline decoration-dotted underline-offset-2">
                      {otherAmounts.map((a) => money(a)).join(' + ')} · change
                    </p>
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    <p className="font-semibold">{money(othersTotal)}</p>
                    <button
                      onClick={clearOthers}
                      className="w-9 h-9 rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10 flex items-center justify-center"
                      aria-label="Remove Others"
                    >
                      <X size={18} />
                    </button>
                  </div>
                </div>
              </div>
            )}
            {lines.length === 0 ? (
              othersTotal > 0 ? null : (
              <p className="px-4 py-10 text-center text-sm text-muted-light dark:text-muted-dark">
                Tap a product to add it to the bill.
              </p>
              )
            ) : (
              lines.map(({ product: p, qty }) => (
                <div key={p.id} className="px-4 py-3 border-b last:border-0 border-border-light dark:border-border-dark">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium truncate">{emojiFor(p)} {p.name}</p>
                      {amounts[p.id] != null ? (
                        <p className="text-xs text-brand-500 dark:text-brand-400 font-medium">
                          Sold by amount · ≈ {qtyLabel(qty, p.unit)}
                        </p>
                      ) : editingPrice === p.id ? (
                        <form
                          className="flex items-center gap-1 mt-1"
                          onSubmit={(e) => { e.preventDefault(); commitPrice(); }}
                        >
                          <span className="text-xs">₹</span>
                          <input
                            autoFocus
                            type="number"
                            inputMode="decimal"
                            min="0"
                            step="any"
                            value={priceDraft}
                            onChange={(e) => setPriceDraft(e.target.value)}
                            onBlur={commitPrice}
                            className="w-24 h-9 px-2 rounded-lg border border-brand-500 bg-transparent text-sm font-semibold"
                            aria-label={`Price per ${p.unit} for ${p.name}`}
                          />
                          <span className="text-xs text-muted-light dark:text-muted-dark">/ {p.unit}</span>
                          <button type="submit" className="ml-1 px-2 h-9 rounded-lg bg-brand-500 text-white text-xs font-semibold">Done</button>
                        </form>
                      ) : (
                        <button
                          onClick={() => openPriceEdit(p)}
                          className="text-xs text-brand-500 dark:text-brand-400 underline decoration-dotted underline-offset-2"
                          title="Change the price for this bill"
                        >
                          {money(priceOf(p))} / {p.unit}
                          {prices[p.id] != null && prices[p.id] !== Number(p.default_price)
                            ? <span className="no-underline"> (usual {money(p.default_price)})</span>
                            : ''} · change
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <p className="font-semibold">{money(lineTotal(p, qty))}</p>
                      <button
                        onClick={() => setQty(p, 0)}
                        className="w-9 h-9 rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10 flex items-center justify-center"
                        aria-label={`Remove ${p.name}`}
                      >
                        <X size={18} />
                      </button>
                    </div>
                  </div>
                  {amounts[p.id] != null ? (
                    <div className="mt-2 flex items-center gap-2">
                      <button
                        onClick={() => addAmount(p, -10)}
                        className="h-10 px-2 rounded-lg border border-border-light dark:border-border-dark text-sm font-semibold hover:border-brand-500"
                        aria-label={`₹10 less ${p.name}`}
                      >
                        −₹10
                      </button>
                      <div className="relative">
                        <span className="absolute left-2 top-1/2 -translate-y-1/2 text-sm text-muted-light dark:text-muted-dark">₹</span>
                        <input
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="any"
                          value={amountDrafts[p.id] ?? amounts[p.id]}
                          onChange={(e) => setAmountDrafts((d) => ({ ...d, [p.id]: e.target.value }))}
                          onBlur={() => commitAmountDraft(p)}
                          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
                          className="w-20 h-10 pl-5 pr-1 text-center rounded-lg border border-border-light dark:border-border-dark bg-transparent font-semibold"
                          aria-label={`${p.name} amount in rupees`}
                        />
                      </div>
                      <button
                        onClick={() => addAmount(p, 10)}
                        className="h-10 px-2 rounded-lg border border-border-light dark:border-border-dark text-sm font-semibold hover:border-brand-500"
                        aria-label={`₹10 more ${p.name}`}
                      >
                        +₹10
                      </button>
                    </div>
                  ) : (
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      onClick={() => add(p, -stepOf(p))}
                      className="w-10 h-10 rounded-lg border border-border-light dark:border-border-dark flex items-center justify-center hover:border-brand-500"
                      aria-label={`Reduce ${p.name}`}
                    >
                      <Minus size={18} />
                    </button>
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      value={qty}
                      onChange={(e) => setQty(p, e.target.value)}
                      className="w-16 xl:w-20 h-10 text-center rounded-lg border border-border-light dark:border-border-dark bg-transparent font-semibold"
                      aria-label={`${p.name} quantity`}
                    />
                    <button
                      onClick={() => add(p, stepOf(p))}
                      className="w-10 h-10 rounded-lg border border-border-light dark:border-border-dark flex items-center justify-center hover:border-brand-500"
                      aria-label={`Add ${p.name}`}
                    >
                      <Plus size={18} />
                    </button>
                    <span className="text-sm text-muted-light dark:text-muted-dark leading-tight whitespace-nowrap">
                      {p.unit}
                      {kindFor(p.unit) !== 'count' && qty < 1 && <span className="block text-xs font-semibold text-brand-500 dark:text-brand-400">= {qtyLabel(qty, p.unit)}</span>}
                    </span>
                  </div>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="px-4 py-3 border-t border-border-light dark:border-border-dark space-y-1">
            <div className="flex justify-between text-sm text-muted-light dark:text-muted-dark">
              <span>{itemCount} item{itemCount === 1 ? '' : 's'}</span>
              <span>Subtotal {money(total)}</span>
            </div>
            <div className="flex justify-between items-baseline">
              <span className="font-semibold">Total</span>
              <span className="text-2xl font-bold text-brand-500 dark:text-brand-400">{money(total)}</span>
            </div>
          </div>

          <div className="px-4 pb-4 space-y-3">
            {message && (
              <div
                className={`flex items-start gap-2 text-sm rounded-lg px-3 py-2 ${
                  message.ok
                    ? 'bg-green-50 dark:bg-green-500/10 text-green-700 dark:text-green-400'
                    : 'bg-red-50 dark:bg-red-500/10 text-red-700 dark:text-red-400'
                }`}
                role="status"
              >
                {message.ok ? <CheckCircle2 size={16} className="mt-0.5 shrink-0" /> : <AlertCircle size={16} className="mt-0.5 shrink-0" />}
                <span>{message.text}</span>
              </div>
            )}


            <button
              onClick={save}
              disabled={!canSave}
              className="w-full py-4 rounded-xl bg-green-600 hover:bg-green-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-lg font-bold"
            >
              {saving
                ? 'Saving…'
                : !customer && !walkIn
                  ? 'Select a customer or Walk-in'
                  : itemCount === 0
                    ? 'Add items to save'
                    : <>{customer ? `Save to ${customer.full_name.split(' ')[0]}'s account` : 'Save walk-in bill'}<span className="hidden pointer-fine:inline"> (F5)</span></>}
            </button>
          </div>

          <div className="px-4 py-3 border-t border-border-light dark:border-border-dark bg-brand-50/50 dark:bg-white/5 flex justify-between text-sm">
            <span className="text-muted-light dark:text-muted-dark">Sales today</span>
            <span className="font-semibold">{money(todayTotal)} · {todayCustomers} customer{todayCustomers === 1 ? '' : 's'}</span>
          </div>
        </aside>
      </div>
      {itemCount > 0 && (
        <div className="md:hidden fixed inset-x-0 bottom-0 z-30 bg-surface-light dark:bg-surface-dark border-t border-border-light dark:border-border-dark px-4 py-3 flex items-center gap-3 shadow-[0_-4px_12px_rgba(0,0,0,0.08)]">
          <div className="min-w-0">
            <p className="text-xs text-muted-light dark:text-muted-dark">{itemCount} item{itemCount === 1 ? '' : 's'}</p>
            <p className="text-xl font-bold text-brand-500 dark:text-brand-400">{money(total)}</p>
          </div>
          <button
            onClick={save}
            disabled={!canSave}
            className="ml-auto flex-1 max-w-xs py-3 rounded-xl bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white font-bold"
          >
            {saving ? 'Saving…' : canSave ? 'Save bill' : itemCount && !customer && !walkIn ? 'Pick customer or Walk-in' : 'Save bill'}
          </button>
        </div>
      )}

      {confirmUndo && lastSaved && (
        <ConfirmDialog
          title="Undo this bill?"
          message={`${lastSaved.name}'s bill of ${money(lastSaved.total)} will be removed${lastSaved.customer ? ' and taken off their account' : ''}. The items come back on screen so you can fix them.`}
          confirmLabel="Undo bill"
          danger
          onConfirm={undoLast}
          onCancel={() => setConfirmUndo(false)}
        />
      )}

      {othersOpen && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => setOthersOpen(false)}>
          <div
            className="w-full max-w-md max-h-[92vh] overflow-y-auto bg-surface-light dark:bg-surface-dark rounded-2xl shadow-xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="Others"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold flex items-center gap-2"><ShoppingBasket size={20} /> Others</h3>
                <p className="text-sm text-muted-light dark:text-muted-dark">Type the price of each item. They are added up.</p>
              </div>
              <button onClick={() => setOthersOpen(false)} className="w-10 h-10 rounded-lg flex items-center justify-center hover:bg-bg-light dark:hover:bg-white/5" aria-label="Close">
                <X size={20} />
              </button>
            </div>

            <form onSubmit={(e) => { e.preventDefault(); addOther(otherDraft); }} className="flex gap-2">
              <div className="relative flex-1">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-lg text-muted-light dark:text-muted-dark">₹</span>
                <input
                  autoFocus
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  value={otherDraft}
                  onChange={(e) => setOtherDraft(e.target.value)}
                  placeholder="Amount"
                  className="w-full h-14 pl-8 pr-3 rounded-xl border border-border-light dark:border-border-dark bg-transparent text-xl font-semibold"
                  aria-label="Item amount in rupees"
                />
              </div>
              <button type="submit" disabled={!(Number(otherDraft) > 0)} className="px-5 h-14 rounded-xl bg-brand-500 hover:bg-brand-600 text-white text-lg font-bold disabled:opacity-40">
                + Add
              </button>
            </form>

            <div className="grid grid-cols-4 gap-2">
              {[10, 20, 30, 50].map((a) => (
                <button key={a} onClick={() => addOther(a)} className="h-12 rounded-xl border border-border-light dark:border-border-dark hover:border-brand-500 font-semibold">
                  +₹{a}
                </button>
              ))}
            </div>

            {otherAmounts.length > 0 && (
              <div className="rounded-xl bg-bg-light dark:bg-white/5 p-3 space-y-2">
                <div className="flex flex-wrap gap-2">
                  {otherAmounts.map((a, i) => (
                    <span key={i} className="inline-flex items-center gap-1 pl-3 pr-1 h-9 rounded-full bg-surface-light dark:bg-surface-dark border border-border-light dark:border-border-dark text-sm font-semibold">
                      {money(a)}
                      <button
                        onClick={() => setOtherAmounts((list) => list.filter((_, j) => j !== i))}
                        className="w-7 h-7 rounded-full flex items-center justify-center text-red-600 hover:bg-red-50 dark:hover:bg-red-500/10"
                        aria-label={`Remove ${money(a)}`}
                      >
                        <X size={14} />
                      </button>
                    </span>
                  ))}
                </div>
                <div className="flex justify-between items-baseline">
                  <span className="text-sm text-muted-light dark:text-muted-dark">{otherAmounts.length} item{otherAmounts.length === 1 ? '' : 's'}</span>
                  <span className="text-xl font-bold text-brand-500 dark:text-brand-400">Total {money(othersTotal)}</span>
                </div>
              </div>
            )}

            <input
              value={otherNote}
              onChange={(e) => setOtherNote(e.target.value.slice(0, 60))}
              placeholder="What items? (optional) e.g. bread, biscuits"
              className="w-full h-12 px-3 rounded-xl border border-border-light dark:border-border-dark bg-transparent"
              aria-label="What the items were"
            />

            <button
              onClick={() => { if (Number(otherDraft) > 0) addOther(otherDraft); setOthersOpen(false); }}
              className="w-full py-3.5 rounded-xl bg-green-600 hover:bg-green-700 text-white text-lg font-bold"
            >
              Done
            </button>
          </div>
        </div>
      )}

      {picker && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          onClick={() => setPicker(null)}
        >
          <div
            className="w-full max-w-md max-h-[92vh] overflow-y-auto bg-surface-light dark:bg-surface-dark rounded-2xl shadow-xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label={`How much ${picker.name}?`}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold">{emojiFor(picker)} {picker.name}</h2>
                <p className="text-sm text-muted-light dark:text-muted-dark">
                  {money(priceOf(picker))} / {picker.unit} · {picker.is_other ? 'Special item' : `${qtyLabel(picker.available_stock, picker.unit)} left`}
                </p>
              </div>
              <button onClick={() => setPicker(null)} className="p-2 rounded-lg hover:bg-brand-50 dark:hover:bg-white/5" aria-label="Close">
                <X size={20} />
              </button>
            </div>

            <p className="text-sm font-semibold">By quantity</p>
            <div className="grid grid-cols-2 gap-3 !mt-2">
              {presetsFor(picker.unit).map((size) => {
                const tooMuch = !picker.is_other && size > Number(picker.available_stock);
                return (
                  <button
                    key={size}
                    onClick={() => pickSize(picker, size)}
                    disabled={tooMuch}
                    className="py-4 rounded-xl border-2 border-border-light dark:border-border-dark hover:border-brand-500 active:bg-brand-50 dark:active:bg-brand-500/10 disabled:opacity-40 flex flex-col items-center"
                  >
                    <span className="text-2xl font-bold">{qtyLabel(size, picker.unit)}</span>
                    <span className="text-sm text-muted-light dark:text-muted-dark">{money(size * priceOf(picker))}</span>
                  </button>
                );
              })}
            </div>

            <form onSubmit={addCustom} className="space-y-1">
              <label htmlFor="custom-qty" className="text-sm font-medium text-muted-light dark:text-muted-dark">
                More than 1 {kindFor(picker.unit) === 'volume' ? 'litre' : 'kg'}? Type it:
              </label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <input
                    id="custom-qty"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    value={customQty}
                    onChange={(e) => setCustomQty(e.target.value)}
                    placeholder="e.g. 2 or 1.5"
                    className="w-full h-12 pl-3 pr-12 rounded-xl border border-border-light dark:border-border-dark bg-transparent text-lg font-semibold"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-light dark:text-muted-dark font-medium">
                    {kindFor(picker.unit) === 'volume' ? 'L' : 'kg'}
                  </span>
                </div>
                <button
                  type="submit"
                  disabled={!(Number(customQty) > 0)}
                  className="px-5 h-12 rounded-xl bg-brand-500 hover:bg-brand-600 text-white font-semibold disabled:opacity-50"
                >
                  Add{Number(customQty) > 0 ? ` ${money(round2(Number(customQty)) * priceOf(picker))}` : ''}
                </button>
              </div>
            </form>
            <div className="pt-3 border-t border-border-light dark:border-border-dark space-y-2">
              <p className="text-sm font-semibold">By amount (₹)</p>
              <div className="grid grid-cols-4 gap-2">
                {AMOUNT_PRESETS.map((amt) => {
                  const res = fromAmount(amt, Number(picker.default_price));
                  const notPossible = !res || (!picker.is_other && res.qty > Number(picker.available_stock));
                  return (
                    <button
                      key={amt}
                      onClick={() => pickAmount(picker, amt)}
                      disabled={notPossible}
                      className="py-3 rounded-xl border-2 border-border-light dark:border-border-dark hover:border-brand-500 active:bg-brand-50 dark:active:bg-brand-500/10 disabled:opacity-40 flex flex-col items-center"
                    >
                      <span className="text-xl font-bold">₹{amt}</span>
                      <span className="text-xs text-muted-light dark:text-muted-dark">{res ? `≈ ${qtyLabel(res.qty, picker.unit)}` : '—'}</span>
                    </button>
                  );
                })}
              </div>
              <form onSubmit={addCustomAmount} className="flex gap-2">
                <div className="relative flex-1">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-light dark:text-muted-dark font-medium">₹</span>
                  <input
                    id="custom-amount"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    value={customAmount}
                    onChange={(e) => setCustomAmount(e.target.value)}
                    placeholder="Type amount, e.g. 30"
                    aria-label="Amount in rupees"
                    className="w-full h-12 pl-7 pr-3 rounded-xl border border-border-light dark:border-border-dark bg-transparent text-lg font-semibold"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!(Number(customAmount) > 0) || !fromAmount(Number(customAmount), Number(picker.default_price))}
                  className="px-5 h-12 rounded-xl bg-brand-500 hover:bg-brand-600 text-white font-semibold disabled:opacity-50"
                >
                  Add{Number(customAmount) > 0 && fromAmount(Number(customAmount), Number(picker.default_price))
                    ? ` ≈ ${qtyLabel(fromAmount(Number(customAmount), Number(picker.default_price)).qty, picker.unit)}`
                    : ''}
                </button>
              </form>
            </div>

          </div>
        </div>
      )}
    </div>
  );
}