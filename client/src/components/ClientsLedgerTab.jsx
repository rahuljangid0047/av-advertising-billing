import React, { useState, useEffect } from 'react';
import {
  Search,
  UserPlus,
  Phone,
  Mail,
  MapPin,
  IndianRupee,
  FileText,
  Edit3,
  PlusCircle,
  Trash2,
  Download,
  FolderOpen,
} from 'lucide-react';
import { api, formatINR, formatNumber } from '../api';
import JobEditModal from './JobEditModal';

export default function ClientsLedgerTab({
  clients,
  rates = [],
  selectedClientId,
  onSelectClient,
  onRefresh,
  onInvoiceGenerated,
}) {
  const [search, setSearch] = useState('');
  const [ledger, setLedger] = useState(null);
  const [loadingLedger, setLoadingLedger] = useState(false);
  const [subTab, setSubTab] = useState('jobs'); // jobs | transactions | payments | invoices
  const [selectedEventId, setSelectedEventId] = useState('ALL');
  const [editingJob, setEditingJob] = useState(null);

  // Modals
  const [showNewClient, setShowNewClient] = useState(false);
  const [newClientForm, setNewClientForm] = useState({ name: '', phone: '', email: '', address: '', gstin: '' });
  const [clientError, setClientError] = useState('');
  const [editingClient, setEditingClient] = useState(false);
  const [clientForm, setClientForm] = useState({ name: '', phone: '', email: '', address: '', gstin: '', notes: '' });
  const [selectedClientIds, setSelectedClientIds] = useState([]);
  const [deletingBulk, setDeletingBulk] = useState(false);

  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [paymentForm, setPaymentForm] = useState({
    amount: '',
    payment_date: new Date().toISOString().slice(0, 10),
    payment_method: 'UPI',
    event_id: '',
    invoice_id: '',
    reference_no: '',
    notes: '',
  });

  useEffect(() => {
    if (!selectedClientId && clients.length > 0) {
      onSelectClient(clients[0].id);
    }
  }, [clients, selectedClientId, onSelectClient]);

  useEffect(() => {
    const validIds = new Set(clients.map((c) => Number(c.id)));
    setSelectedClientIds((prev) => prev.filter((id) => validIds.has(Number(id))));
  }, [clients]);

  useEffect(() => {
    if (!selectedClientId) {
      setLedger(null);
      return;
    }
    let cancelled = false;
    setLoadingLedger(true);
    api
      .getClientLedger(selectedClientId)
      .then((res) => {
        if (!cancelled) {
          setLedger(res);
          setClientForm({
            name: res.client.name || '',
            phone: res.client.phone || '',
            email: res.client.email || '',
            address: res.client.address || '',
            gstin: res.client.gstin || '',
            notes: res.client.notes || '',
          });
        }
      })
      .catch((err) => console.error(err))
      .finally(() => {
        if (!cancelled) setLoadingLedger(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedClientId, clients]);

  async function reloadLedger() {
    if (!selectedClientId) return;
    const res = await api.getClientLedger(selectedClientId);
    setLedger(res);
    onRefresh();
  }

  async function handleCreateClient(e) {
    e.preventDefault();
    setClientError('');
    try {
      const res = await api.createClient(newClientForm);
      setShowNewClient(false);
      setNewClientForm({ name: '', phone: '', email: '', address: '', gstin: '' });
      onRefresh();
      onSelectClient(res.client.id);
    } catch (err) {
      setClientError(err.message);
    }
  }

  async function handleDeleteClient(c) {
    if (
      !window.confirm(
        `Delete client "${c.name}" and all their events, print jobs, payments, and invoices from the website? Original files on disk will NOT be deleted.`
      )
    ) {
      return;
    }
    await api.deleteClient(c.id);
    setSelectedClientIds((prev) => prev.filter((id) => Number(id) !== Number(c.id)));
    if (Number(selectedClientId) === Number(c.id)) {
      onSelectClient(null);
      setLedger(null);
    }
    onRefresh();
  }

  function toggleClientSelected(clientId) {
    const numId = Number(clientId);
    setSelectedClientIds((prev) =>
      prev.includes(numId) ? prev.filter((id) => id !== numId) : [...prev, numId]
    );
  }

  function toggleSelectAllFiltered() {
    const filteredIds = filteredClients.map((c) => Number(c.id));
    const allSelected =
      filteredIds.length > 0 && filteredIds.every((id) => selectedClientIds.includes(id));
    if (allSelected) {
      const filteredSet = new Set(filteredIds);
      setSelectedClientIds((prev) => prev.filter((id) => !filteredSet.has(id)));
    } else {
      setSelectedClientIds((prev) => Array.from(new Set([...prev, ...filteredIds])));
    }
  }

  async function handleBulkDeleteClients() {
    if (selectedClientIds.length === 0) return;
    if (
      !window.confirm(
        `Delete ${selectedClientIds.length} selected client(s) and all their events, print jobs, payments, and invoices from the website? Original files on disk will NOT be deleted.`
      )
    ) {
      return;
    }
    setDeletingBulk(true);
    try {
      await api.deleteClients(selectedClientIds);
      if (selectedClientIds.includes(Number(selectedClientId))) {
        onSelectClient(null);
        setLedger(null);
      }
      setSelectedClientIds([]);
      onRefresh();
    } finally {
      setDeletingBulk(false);
    }
  }

  async function handleSaveClientDetails(e) {
    e.preventDefault();
    await api.updateClient(selectedClientId, clientForm);
    setEditingClient(false);
    await reloadLedger();
  }

  async function handleRecordPayment(e) {
    e.preventDefault();
    await api.recordPayment(selectedClientId, {
      ...paymentForm,
      amount: Number(paymentForm.amount),
      event_id: paymentForm.event_id ? Number(paymentForm.event_id) : null,
      invoice_id: paymentForm.invoice_id ? Number(paymentForm.invoice_id) : null,
    });
    setShowPaymentModal(false);
    setPaymentForm({
      amount: '',
      payment_date: new Date().toISOString().slice(0, 10),
      payment_method: 'UPI',
      event_id: '',
      invoice_id: '',
      reference_no: '',
      notes: '',
    });
    await reloadLedger();
  }

  async function handleDeletePayment(paymentId) {
    if (!window.confirm('Delete this payment record?')) return;
    await api.deletePayment(paymentId);
    await reloadLedger();
  }

  async function handleQuickInvoice(eventId = null) {
    try {
      const res = await api.createInvoice({
        client_id: selectedClientId,
        event_id: eventId,
        use_client_payments: true,
      });
      await reloadLedger();
      if (onInvoiceGenerated) {
        onInvoiceGenerated(res.invoice);
      }
    } catch (err) {
      alert(err.message);
    }
  }

  const filteredClients = clients.filter((c) =>
    c.name.toLowerCase().includes(search.trim().toLowerCase()) ||
    (c.phone || '').toLowerCase().includes(search.trim().toLowerCase())
  );

  const visibleJobs =
    ledger?.jobs?.filter((j) =>
      selectedEventId === 'ALL' ? true : String(j.event_id) === String(selectedEventId)
    ) || [];

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Client List Sidebar */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-4 xl:col-span-3">
        <div className="border-b border-slate-100 p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">Clients ({clients.length})</h2>
            <button
              type="button"
              onClick={() => setShowNewClient(true)}
              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <UserPlus className="h-3.5 w-3.5" /> Add
            </button>
          </div>
          <div className="relative mt-3">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search client..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pr-3 pl-9 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
          </div>
          {filteredClients.length > 0 && (
            <div className="mt-2.5 flex items-center justify-between gap-2 text-xs">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-slate-600 select-none">
                <input
                  type="checkbox"
                  checked={
                    filteredClients.length > 0 &&
                    filteredClients.every((c) => selectedClientIds.includes(Number(c.id)))
                  }
                  onChange={toggleSelectAllFiltered}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <span>Select all ({filteredClients.length})</span>
              </label>
              {selectedClientIds.length > 0 && (
                <button
                  type="button"
                  onClick={handleBulkDeleteClients}
                  disabled={deletingBulk}
                  className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  <Trash2 className="h-3 w-3" />
                  {deletingBulk ? 'Deleting...' : `Delete (${selectedClientIds.length})`}
                </button>
              )}
            </div>
          )}
        </div>

        <div className="max-h-[680px] divide-y divide-slate-100 overflow-y-auto">
          {filteredClients.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">No clients found.</div>
          ) : (
            filteredClients.map((c) => {
              const active = Number(selectedClientId) === Number(c.id);
              const checked = selectedClientIds.includes(Number(c.id));
              return (
                <div
                  key={c.id}
                  className={`flex items-center justify-between gap-2 px-4 py-3 transition ${
                    active ? 'bg-indigo-50/80 ring-1 ring-inset ring-indigo-200' : 'hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => toggleClientSelected(c.id)}
                    aria-label={`Select ${c.name}`}
                    className="h-4 w-4 shrink-0 cursor-pointer rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedEventId('ALL');
                      onSelectClient(c.id);
                    }}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-semibold text-slate-900">{c.name}</span>
                      {c.verification_pending_count > 0 && (
                        <span className="shrink-0 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                          {c.verification_pending_count} verify
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex items-center justify-between text-xs text-slate-500">
                      <span>{c.event_count} event(s) · {c.total_jobs} job(s)</span>
                      <span
                        className={`font-semibold tabular-nums ${
                          c.remaining_balance > 0 ? 'text-rose-600' : 'text-emerald-700'
                        }`}
                      >
                        Bal {formatINR(c.remaining_balance)}
                      </span>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteClient(c);
                    }}
                    title={`Delete ${c.name}`}
                    className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Selected Client Account & Ledger */}
      <div className="space-y-5 lg:col-span-8 xl:col-span-9">
        {!selectedClientId || !ledger ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-sm text-slate-400">
            {loadingLedger ? 'Loading client ledger...' : 'Select a client to view their account, events, print jobs, and payment ledger.'}
          </div>
        ) : (
          <>
            {/* Client Header Card */}
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
                <div>
                  <div className="flex items-center gap-2.5">
                    <h2 className="text-xl font-bold text-slate-900">{ledger.client.name}</h2>
                    <button
                      type="button"
                      onClick={() => setEditingClient(!editingClient)}
                      className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50"
                    >
                      {editingClient ? 'Close Edit' : 'Edit Contact'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteClient(ledger.client)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete Client
                    </button>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                    <span className="inline-flex items-center gap-1">
                      <Phone className="h-3.5 w-3.5" /> {ledger.client.phone || 'No phone'}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Mail className="h-3.5 w-3.5" /> {ledger.client.email || 'No email'}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="h-3.5 w-3.5" /> {ledger.client.address || 'No address'}
                    </span>
                    {ledger.client.gstin && <span>GSTIN: {ledger.client.gstin}</span>}
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setShowPaymentModal(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                  >
                    <PlusCircle className="h-4 w-4" /> Record Payment
                  </button>
                  <button
                    type="button"
                    onClick={() => handleQuickInvoice(selectedEventId === 'ALL' ? null : Number(selectedEventId))}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    <FileText className="h-4 w-4" />
                    {selectedEventId === 'ALL' ? 'Generate Client PDF Invoice' : 'Generate Event PDF Invoice'}
                  </button>
                </div>
              </div>

              {editingClient && (
                <form onSubmit={handleSaveClientDetails} className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3">
                  <input
                    type="text"
                    value={clientForm.name}
                    onChange={(e) => setClientForm({ ...clientForm, name: e.target.value })}
                    placeholder="Client Name"
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                    required
                  />
                  <input
                    type="text"
                    value={clientForm.phone}
                    onChange={(e) => setClientForm({ ...clientForm, phone: e.target.value })}
                    placeholder="Phone Number"
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  <input
                    type="email"
                    value={clientForm.email}
                    onChange={(e) => setClientForm({ ...clientForm, email: e.target.value })}
                    placeholder="Email"
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  <input
                    type="text"
                    value={clientForm.address}
                    onChange={(e) => setClientForm({ ...clientForm, address: e.target.value })}
                    placeholder="Address"
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs sm:col-span-2"
                  />
                  <input
                    type="text"
                    value={clientForm.gstin}
                    onChange={(e) => setClientForm({ ...clientForm, gstin: e.target.value })}
                    placeholder="GSTIN"
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  <div className="sm:col-span-3 flex justify-end">
                    <button
                      type="submit"
                      className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                    >
                      Save Contact Details
                    </button>
                  </div>
                </form>
              )}

              {/* Ledger KPI Summary */}
              <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl bg-slate-50 p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">Total Billed Amount</div>
                  <div className="mt-1 text-lg font-bold tabular-nums text-slate-900">
                    {formatINR(ledger.summary.total_billed)}
                  </div>
                </div>
                <div className="rounded-xl bg-emerald-50 p-3.5">
                  <div className="text-[11px] font-medium text-emerald-700">Amount Paid</div>
                  <div className="mt-1 text-lg font-bold tabular-nums text-emerald-800">
                    {formatINR(ledger.summary.total_paid)}
                  </div>
                </div>
                <div className={`rounded-xl p-3.5 ${ledger.summary.remaining_balance > 0 ? 'bg-rose-50' : 'bg-slate-50'}`}>
                  <div className={`text-[11px] font-medium ${ledger.summary.remaining_balance > 0 ? 'text-rose-700' : 'text-slate-500'}`}>
                    Remaining Balance
                  </div>
                  <div className={`mt-1 text-lg font-bold tabular-nums ${ledger.summary.remaining_balance > 0 ? 'text-rose-700' : 'text-slate-900'}`}>
                    {formatINR(ledger.summary.remaining_balance)}
                  </div>
                </div>
                <div className="rounded-xl bg-indigo-50 p-3.5">
                  <div className="text-[11px] font-medium text-indigo-700">Production Output</div>
                  <div className="mt-1 text-lg font-bold tabular-nums text-indigo-900">
                    {formatNumber(ledger.summary.total_quantity)} pcs
                  </div>
                  <div className="text-[11px] text-indigo-700">
                    {formatNumber(ledger.summary.total_area_sqft)} sq.ft
                  </div>
                </div>
              </div>
            </div>

            {/* Event Filter Strip */}
            {ledger.events.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500">
                  <FolderOpen className="h-3.5 w-3.5" /> Events:
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedEventId('ALL')}
                  className={`rounded-full px-3 py-1 text-xs font-medium ${
                    selectedEventId === 'ALL'
                      ? 'bg-slate-900 text-white'
                      : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
                  }`}
                >
                  All Events ({ledger.jobs.length})
                </button>
                {ledger.events.map((ev) => (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => setSelectedEventId(ev.id)}
                    className={`rounded-full px-3 py-1 text-xs font-medium ${
                      String(selectedEventId) === String(ev.id)
                        ? 'bg-indigo-600 text-white'
                        : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {ev.name} · {formatINR(ev.total_billed)}
                  </button>
                ))}
              </div>
            )}

            {/* Ledger Sub-Navigation */}
            <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-wrap gap-1 border-b border-slate-100 px-4 pt-3">
                {[
                  { id: 'jobs', label: `Print Jobs (${visibleJobs.length})` },
                  { id: 'transactions', label: `Date-wise Ledger (${ledger.transactions.length})` },
                  { id: 'payments', label: `Payment History (${ledger.payments.length})` },
                  { id: 'invoices', label: `Invoices (${ledger.invoices.length})` },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setSubTab(tab.id)}
                    className={`border-b-2 px-4 py-2.5 text-xs font-semibold transition ${
                      subTab === tab.id
                        ? 'border-indigo-600 text-indigo-600'
                        : 'border-transparent text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Print Jobs Table */}
              {subTab === 'jobs' && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 text-xs font-medium text-slate-500">
                      <tr>
                        <th className="px-4 py-3">Date</th>
                        <th className="px-4 py-3">File</th>
                        <th className="px-4 py-3">Date/Month Folder</th>
                        <th className="px-4 py-3">P Name & Material</th>
                        <th className="px-4 py-3 text-right">H × W</th>
                        <th className="px-4 py-3 text-right">Qty</th>
                        <th className="px-4 py-3 text-right">Sq.Ft</th>
                        <th className="px-4 py-3 text-right">Rate Snapshot</th>
                        <th className="px-4 py-3 text-right">Amount</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-5 py-3 text-right">Edit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {visibleJobs.length === 0 ? (
                        <tr>
                          <td colSpan={11} className="px-5 py-8 text-center text-xs text-slate-400">
                            No print jobs for this selection.
                          </td>
                        </tr>
                      ) : (
                        visibleJobs.map((j) => (
                          <tr key={j.id} className="hover:bg-slate-50">
                            <td className="px-4 py-3 whitespace-nowrap font-mono text-xs text-slate-600 tabular-nums">
                              {j.job_date}
                            </td>
                            <td className="px-4 py-3">
                              <div className="font-mono text-xs font-semibold text-slate-900">{j.primary_filename}</div>
                              {(j.files || []).length > 0 && (
                                <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-slate-400">
                                  {(j.files || []).map((f) => (
                                    <span
                                      key={f.id}
                                      className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-600"
                                    >
                                      {f.extension.replace('.', '').toUpperCase()}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-700">{j.date_folder || j.event_name}</td>
                            <td className="px-4 py-3 text-xs">
                              <div className="font-medium text-slate-800">{j.p_name || j.material || '-'}</div>
                              {j.material && (
                                <div className="text-[11px] text-slate-500">Material: {j.material}</div>
                              )}
                            </td>
                            <td className="px-4 py-3 text-right font-mono text-xs text-slate-700">
                              {j.height && j.width ? `${j.height} × ${j.width}` : '-'}
                            </td>
                            <td className="px-4 py-3 text-right tabular-nums text-xs font-semibold text-slate-800">
                              {j.quantity || 0}
                            </td>
                            <td className="px-4 py-3 text-right tabular-nums text-xs text-slate-600">
                              {j.area_sqft > 0 ? j.area_sqft : '-'}
                            </td>
                            <td className="px-4 py-3 text-right text-xs tabular-nums text-slate-600">
                              {j.applied_rate > 0 ? (
                                <div>
                                  <div>{formatINR(j.applied_rate)}</div>
                                  <div className="text-[10px] text-slate-400">{j.pricing_method}</div>
                                </div>
                              ) : (
                                '-'
                              )}
                            </td>
                            <td className="px-4 py-3 text-right font-bold tabular-nums text-slate-900">
                              {formatINR(j.total_amount)}
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  j.status === 'Auto-Billed'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : j.status === 'Verified'
                                      ? 'bg-sky-50 text-sky-700'
                                      : j.status === 'Voided'
                                        ? 'bg-slate-100 text-slate-500'
                                        : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {j.status}
                              </span>
                              {j.verification_reason && (
                                <div className="mt-0.5 max-w-[180px] text-[10px] text-amber-700">
                                  {j.verification_reason}
                                </div>
                              )}
                            </td>
                            <td className="px-5 py-3 text-right">
                              <button
                                type="button"
                                onClick={() => setEditingJob(j)}
                                className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:border-indigo-300 hover:text-indigo-600"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Date-wise Transaction History */}
              {subTab === 'transactions' && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 text-xs font-medium text-slate-500">
                      <tr>
                        <th className="px-5 py-3">Date</th>
                        <th className="px-4 py-3">Type</th>
                        <th className="px-4 py-3">Event & Description</th>
                        <th className="px-4 py-3 text-right">Billed (+)</th>
                        <th className="px-4 py-3 text-right">Paid (-)</th>
                        <th className="px-5 py-3 text-right">Running Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {ledger.transactions.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-5 py-8 text-center text-xs text-slate-400">
                            No transactions yet.
                          </td>
                        </tr>
                      ) : (
                        ledger.transactions.map((t) => (
                          <tr key={t.uid} className="hover:bg-slate-50">
                            <td className="px-5 py-3 text-xs tabular-nums text-slate-600">{t.date}</td>
                            <td className="px-4 py-3">
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  t.type === 'BILL'
                                    ? 'bg-indigo-50 text-indigo-700'
                                    : 'bg-emerald-50 text-emerald-700'
                                }`}
                              >
                                {t.type}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-xs">
                              <div className="font-medium text-slate-900">{t.description}</div>
                              <div className="text-slate-400">{t.event_name}</div>
                            </td>
                            <td className="px-4 py-3 text-right font-semibold tabular-nums text-slate-900">
                              {t.debit > 0 ? formatINR(t.debit) : '-'}
                            </td>
                            <td className="px-4 py-3 text-right font-semibold tabular-nums text-emerald-700">
                              {t.credit > 0 ? formatINR(t.credit) : '-'}
                            </td>
                            <td
                              className={`px-5 py-3 text-right font-bold tabular-nums ${
                                t.running_balance > 0 ? 'text-rose-600' : 'text-emerald-700'
                              }`}
                            >
                              {formatINR(t.running_balance)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Payment History */}
              {subTab === 'payments' && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 text-xs font-medium text-slate-500">
                      <tr>
                        <th className="px-5 py-3">Date</th>
                        <th className="px-4 py-3">Method</th>
                        <th className="px-4 py-3">Event / Invoice</th>
                        <th className="px-4 py-3">Reference / Notes</th>
                        <th className="px-4 py-3 text-right">Amount</th>
                        <th className="px-5 py-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {ledger.payments.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-5 py-8 text-center text-xs text-slate-400">
                            No payments recorded yet. Click "Record Payment" above to add one.
                          </td>
                        </tr>
                      ) : (
                        ledger.payments.map((p) => (
                          <tr key={p.id} className="hover:bg-slate-50">
                            <td className="px-5 py-3 text-xs tabular-nums text-slate-600">{p.payment_date}</td>
                            <td className="px-4 py-3 text-xs font-semibold text-slate-800">{p.payment_method}</td>
                            <td className="px-4 py-3 text-xs text-slate-600">
                              {p.event_name || 'General Account'}
                              {p.invoice_number && ` · #${p.invoice_number}`}
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-500">
                              {[p.reference_no, p.notes].filter(Boolean).join(' — ') || '-'}
                            </td>
                            <td className="px-4 py-3 text-right font-bold tabular-nums text-emerald-700">
                              {formatINR(p.amount)}
                            </td>
                            <td className="px-5 py-3 text-right">
                              <button
                                type="button"
                                onClick={() => handleDeletePayment(p.id)}
                                className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Client Invoices */}
              {subTab === 'invoices' && (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 text-xs font-medium text-slate-500">
                      <tr>
                        <th className="px-5 py-3">Invoice #</th>
                        <th className="px-4 py-3">Date</th>
                        <th className="px-4 py-3">Event</th>
                        <th className="px-4 py-3 text-right">Total</th>
                        <th className="px-4 py-3 text-right">Paid</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-5 py-3 text-right">PDF</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {ledger.invoices.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="px-5 py-8 text-center text-xs text-slate-400">
                            No invoices generated for this client yet.
                          </td>
                        </tr>
                      ) : (
                        ledger.invoices.map((inv) => (
                          <tr key={inv.id} className="hover:bg-slate-50">
                            <td className="px-5 py-3 font-mono text-xs font-semibold text-slate-900">
                              {inv.invoice_number}
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-600">{inv.invoice_date}</td>
                            <td className="px-4 py-3 text-xs text-slate-600">{inv.event_name || 'All Events'}</td>
                            <td className="px-4 py-3 text-right font-bold tabular-nums text-slate-900">
                              {formatINR(inv.final_total)}
                            </td>
                            <td className="px-4 py-3 text-right tabular-nums text-emerald-700">
                              {formatINR(inv.paid_amount)}
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  inv.status === 'Paid'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : inv.status === 'Partial'
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-rose-50 text-rose-700'
                                }`}
                              >
                                {inv.status}
                              </span>
                            </td>
                            <td className="px-5 py-3 text-right">
                              <a
                                href={`/api/invoices/${inv.id}/pdf`}
                                className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white hover:bg-slate-800"
                              >
                                <Download className="h-3.5 w-3.5" /> PDF
                              </a>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Add Client Modal */}
      {showNewClient && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleCreateClient}
            className="w-full max-w-md space-y-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
          >
            <h3 className="text-base font-semibold text-slate-900">Add New Client</h3>
            {clientError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                {clientError}
              </div>
            )}
            <input
              type="text"
              placeholder="Client Name *"
              value={newClientForm.name}
              onChange={(e) => setNewClientForm({ ...newClientForm, name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            />
            <input
              type="text"
              placeholder="Phone"
              value={newClientForm.phone}
              onChange={(e) => setNewClientForm({ ...newClientForm, phone: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="email"
              placeholder="Email"
              value={newClientForm.email}
              onChange={(e) => setNewClientForm({ ...newClientForm, email: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              placeholder="Address"
              value={newClientForm.address}
              onChange={(e) => setNewClientForm({ ...newClientForm, address: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewClient(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                Create Client
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Record Payment Modal */}
      {showPaymentModal && ledger && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleRecordPayment}
            className="w-full max-w-md space-y-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Record Payment — {ledger.client.name}</h3>
              <IndianRupee className="h-4 w-4 text-emerald-600" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Amount (₹)</label>
              <input
                type="number"
                step="any"
                min="1"
                value={paymentForm.amount}
                onChange={(e) => setPaymentForm({ ...paymentForm, amount: e.target.value })}
                placeholder={`Remaining balance: ${ledger.summary.remaining_balance}`}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold tabular-nums"
                required
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Payment Date</label>
                <input
                  type="date"
                  value={paymentForm.payment_date}
                  onChange={(e) => setPaymentForm({ ...paymentForm, payment_date: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  required
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Method</label>
                <select
                  value={paymentForm.payment_method}
                  onChange={(e) => setPaymentForm({ ...paymentForm, payment_method: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="UPI">UPI</option>
                  <option value="Cash">Cash</option>
                  <option value="Bank Transfer">Bank Transfer</option>
                  <option value="Cheque">Cheque</option>
                  <option value="Card">Card</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Event (optional)</label>
                <select
                  value={paymentForm.event_id}
                  onChange={(e) => setPaymentForm({ ...paymentForm, event_id: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="">General Account</option>
                  {ledger.events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Invoice (optional)</label>
                <select
                  value={paymentForm.invoice_id}
                  onChange={(e) => setPaymentForm({ ...paymentForm, invoice_id: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="">Unlinked</option>
                  {ledger.invoices.map((inv) => (
                    <option key={inv.id} value={inv.id}>
                      {inv.invoice_number} ({inv.status})
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <input
              type="text"
              placeholder="Reference / UTR / Cheque #"
              value={paymentForm.reference_no}
              onChange={(e) => setPaymentForm({ ...paymentForm, reference_no: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              placeholder="Notes"
              value={paymentForm.notes}
              onChange={(e) => setPaymentForm({ ...paymentForm, notes: e.target.value })}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowPaymentModal(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                Save Payment
              </button>
            </div>
          </form>
        </div>
      )}

      {editingJob && (
        <JobEditModal
          job={editingJob}
          rates={rates}
          onClose={() => setEditingJob(null)}
          onSaved={() => {
            setEditingJob(null);
            reloadLedger();
          }}
        />
      )}
    </div>
  );
}
