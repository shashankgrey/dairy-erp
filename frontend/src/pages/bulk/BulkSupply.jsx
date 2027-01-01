import { NavLink, Route, Routes } from 'react-router-dom';
import Overview from './Overview';
import NewBill from './NewBill';
import Clients from './Clients';
import AddClient from './AddClient';
import ClientPage from './ClientPage';

export default function BulkSupply() {
  const tab = ({ isActive }) =>
    `rounded-lg px-4 py-2 font-medium ${isActive ? 'bg-brand-500 text-white' : 'text-muted-light dark:text-muted-dark'}`;
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <h1 className="mr-3 text-xl font-bold">Bulk Supply</h1>
        <NavLink to="/bulk" end className={tab}>Summary</NavLink>
        <NavLink to="/bulk/bill" className={tab}>New bulk bill</NavLink>
        <NavLink to="/bulk/clients" className={tab}>Clients</NavLink>
        <NavLink to="/bulk/add-client" className={tab}>Add client</NavLink>
      </div>
      <Routes>
        <Route index element={<Overview />} />
        <Route path="bill" element={<NewBill />} />
        <Route path="clients" element={<Clients />} />
        <Route path="add-client" element={<AddClient />} />
        <Route path="clients/:id" element={<ClientPage />} />
      </Routes>
    </div>
  );
}
