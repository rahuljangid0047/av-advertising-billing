import React, { useState, useEffect } from 'react';
import { FileText, Download, Eye, Plus, Trash2, CheckCircle2 } from 'lucide-react';
import { api, formatINR } from '../api';

export default function InvoicesTab({ invoices, clients, onRefresh }) {
  const [clientId, setClientId] = useState('');
  const [events, setEvents] = useState([]);
  const [eventId, setEventId] = useState('');
  const [discount, setDiscount] = useState('0');
  const [paidAmount, setPaidAmount] = useState('');
  const [useClientPayments, setUseClientPayments] = useState(true);
  const [invoiceDate, setInvoiceDate] = useState(new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  const [editingInv, setEditingInv] = useState(null);
  const [editPaid, setEditPaid] = useState('0');
  const [editDiscount, setEditDiscount] = useState('0');

  useEffect(() => {
    if (!clientId && clients.length > 0) {
      setClientId(String(clients[0].id));
    }
  }, [clients, clientId]);

  useEffect(() => {
    if (!clientId) {
      setEvents([]);
      return;
    }
    api
      .getClientLedger(clientId)
      .then((res) => {
        setEvents(res.events || []);
        setEventId('');
      })
      .catch(() => setEvents([]));
  }, [clientId]);

  async function handleCreateInvoice(e) {
    e.preventDefault();
    setCreating(true);
    setError('');
    try {
      await api.createInvoice({
        client_id: Number(clientId),
        event_id: eventId ? Number(eventId) : null,
        discount_amount: Number(discount) || 0,
        paid_amount: paidAmount === '' ? null : Number(paidAmount),
        use_client_payments: paidAmount === '' ? useClientPayments : false,
        invoice_date: invoiceDate,
        notes,
      });
      setDiscount('0');
      setPaidAmount('');
      setNotes('');
      onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  }

  async function handleUpdateInvoice(e) {
    e.preventDefault();
    await api.updateInvoice(editingInv.id, {
      discount_amount: Number(editDiscount) || 0,
      paid_amount: Number(editPaid) || 0,
    });
    setEditingInv(null);
    onRefresh();
  }

  async function handleDeleteInvoice(inv) {
    if (!window.confirm(`Delete invoice ${inv.invoice_number}?`)) return;
    await api.deleteInvoice(inv.id);
    onRefresh();
  }

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      {/* Generate Invoice Form */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-1">
        <div className="flex items-center gap-2">
          <FileText className="h-5 w-5 text-indigo-600" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">Generate PDF Invoice</h2>
            <p className="text-xs text-slate-500">AV Advertising official client/event invoice</p>
          </div>
        </div>

        <form onSubmit={handleCreateInvoice} className="mt-4 space-y-3.5">
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Client</label>
            <select
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              required
            >
              <option value="">Select client...</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} (Billed {formatINR(c.total_billed)})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Event Scope</label>
            <select
              value={eventId}
              onChange={(e) => setEventId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">All Events (Consolidated Client Invoice)</option>
              {events.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.name} ({ev.job_count} jobs · {formatINR(ev.total_billed)})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Invoice Date</label>
              <input
                type="date"
                value={invoiceDate}
                onChange={(e) => setInvoiceDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Discount (₹)</label>
              <input
                type="number"
                step="any"
                min="0"
                value={discount}
                onChange={(e) => setDiscount(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Paid Amount Override (₹) — optional
            </label>
            <input
              type="number"
              step="any"
              min="0"
              value={paidAmount}
              onChange={(e) => setPaidAmount(e.target.value)}
              placeholder="Leave blank to auto-pull ledger payments"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
            />
            {paidAmount === '' && (
              <label className="mt-1.5 flex items-center gap-2 text-xs text-slate-600">
                <input
                  type="checkbox"
                  checked={useClientPayments}
                  onChange={(e) => setUseClientPayments(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Apply recorded client/event payments automatically
              </label>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Invoice Notes / Terms</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Payment due within 7 days via UPI / Bank Transfer"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
            />
          </div>

          <button
            type="submit"
            disabled={creating || !clientId}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            {creating ? 'Generating...' : 'Generate Invoice & PDF'}
          </button>
        </form>
      </div>

      {/* Invoices List */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-2">
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">Generated Invoices ({invoices.length})</h2>
          <p className="text-xs text-slate-500">Download or preview printable AV Advertising PDF invoices</p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-5 py-3">Invoice #</th>
                <th className="px-4 py-3">Client / Event</th>
                <th className="px-4 py-3 text-right">Final Total</th>
                <th className="px-4 py-3 text-right">Paid</th>
                <th className="px-4 py-3 text-right">Balance</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {invoices.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center text-xs text-slate-400">
                    No invoices generated yet. Select a client on the left to create one.
                  </td>
                </tr>
              ) : (
                invoices.map((inv) => (
                  <tr key={inv.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3">
                      <div className="font-mono text-xs font-bold text-slate-900">{inv.invoice_number}</div>
                      <div className="text-[11px] text-slate-400">{inv.invoice_date} · {inv.item_count} item(s)</div>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="font-semibold text-slate-900">{inv.client_name}</div>
                      <div className="text-slate-500">{inv.event_name || 'All Events'}</div>
                    </td>
                    <td className="px-4 py-3 text-right text-xs font-bold tabular-nums text-slate-900">
                      {formatINR(inv.final_total)}
                      {inv.discount_amount > 0 && (
                        <div className="text-[10px] font-normal text-slate-400">
                          Disc -{formatINR(inv.discount_amount)}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right text-xs tabular-nums text-emerald-700">
                      {formatINR(inv.paid_amount)}
                    </td>
                    <td
                      className={`px-4 py-3 text-right text-xs font-semibold tabular-nums ${
                        inv.remaining_balance > 0 ? 'text-rose-600' : 'text-emerald-700'
                      }`}
                    >
                      {formatINR(inv.remaining_balance)}
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingInv(inv);
                          setEditPaid(String(inv.paid_amount));
                          setEditDiscount(String(inv.discount_amount));
                        }}
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                          inv.status === 'Paid'
                            ? 'bg-emerald-50 text-emerald-700'
                            : inv.status === 'Partial'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-rose-50 text-rose-700'
                        }`}
                        title="Click to update paid/discount"
                      >
                        {inv.status}
                      </button>
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <a
                          href={`/api/invoices/${inv.id}/pdf?preview=1`}
                          target="_blank"
                          rel="noreferrer"
                          className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100"
                          title="Preview PDF"
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </a>
                        <a
                          href={`/api/invoices/${inv.id}/pdf`}
                          className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                        >
                          <Download className="h-3.5 w-3.5" /> PDF
                        </a>
                        <button
                          type="button"
                          onClick={() => handleDeleteInvoice(inv)}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Edit Invoice Paid/Discount Modal */}
      {editingInv && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleUpdateInvoice}
            className="w-full max-w-sm space-y-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
          >
            <h3 className="text-base font-semibold text-slate-900">Update {editingInv.invoice_number}</h3>
            <p className="text-xs text-slate-500">Subtotal: {formatINR(editingInv.subtotal)}</p>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Discount (₹)</label>
              <input
                type="number"
                step="any"
                min="0"
                value={editDiscount}
                onChange={(e) => setEditDiscount(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Paid Amount (₹)</label>
              <input
                type="number"
                step="any"
                min="0"
                value={editPaid}
                onChange={(e) => setEditPaid(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingInv(null)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                <CheckCircle2 className="h-3.5 w-3.5" /> Update
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
