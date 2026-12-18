import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Search,
  Edit3,
  FlaskConical,
  AlertTriangle,
  CheckCircle2,
  FileCode,
  FileSpreadsheet,
  Filter,
  Calculator,
  X,
} from 'lucide-react';
import { api, formatINR } from '../api';
import JobEditModal from './JobEditModal';

const MONTHS = [
  { value: '01', label: 'January (01)' },
  { value: '02', label: 'February (02)' },
  { value: '03', label: 'March (03)' },
  { value: '04', label: 'April (04)' },
  { value: '05', label: 'May (05)' },
  { value: '06', label: 'June (06)' },
  { value: '07', label: 'July (07)' },
  { value: '08', label: 'August (08)' },
  { value: '09', label: 'September (09)' },
  { value: '10', label: 'October (10)' },
  { value: '11', label: 'November (11)' },
  { value: '12', label: 'December (12)' },
];

function RemarksCell({ job, onSaved }) {
  const [val, setVal] = useState(job.remarks || '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setVal(job.remarks || '');
  }, [job.remarks]);

  async function saveIfChanged() {
    const trimmed = val.trim();
    if (trimmed === (job.remarks || '').trim()) return;
    setSaving(true);
    try {
      await api.updateJob(job.id, { remarks: trimmed });
      onSaved();
    } finally {
      setSaving(false);
    }
  }

  return (
    <input
      type="text"
      value={val}
      disabled={saving}
      onChange={(e) => setVal(e.target.value)}
      onBlur={saveIfChanged}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur();
        }
      }}
      placeholder="Add remark..."
      className="w-36 rounded-lg border border-transparent bg-transparent px-2 py-1 text-xs text-slate-700 transition hover:border-slate-200 focus:border-indigo-400 focus:bg-white focus:outline-none"
    />
  );
}

export default function JobsQueueTab({
  jobs,
  rates = [],
  statusFilter,
  onStatusFilterChange,
  onRefresh,
  onSelectClient,
}) {
  const [search, setSearch] = useState('');
  const [clientFilter, setClientFilter] = useState('ALL');
  const [yearFilter, setYearFilter] = useState('ALL');
  const [monthFilter, setMonthFilter] = useState('ALL');
  const [dateFilter, setDateFilter] = useState('');
  const [recalculating, setRecalculating] = useState(false);
  const [rateSyncNotice, setRateSyncNotice] = useState('');

  const [editingJob, setEditingJob] = useState(null);
  const [showSimModal, setShowSimModal] = useState(false);
  const [simForm, setSimForm] = useState({
    client_name: 'Ashok',
    event_name: '16 Dec 2026',
    filename: '10x5_2_Flex_Banner.jpg',
  });
  const [simResult, setSimResult] = useState(null);

  // Deduplicate jobs strictly by job.id
  const uniqueJobs = useMemo(() => {
    const seen = new Map();
    for (const j of jobs || []) {
      if (!seen.has(j.id)) seen.set(j.id, j);
    }
    return Array.from(seen.values());
  }, [jobs]);

  const clientOptions = useMemo(() => {
    const map = new Map();
    for (const j of uniqueJobs) {
      if (j.client_id && j.client_name && !map.has(j.client_id)) {
        map.set(j.client_id, j.client_name);
      }
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id: String(id), name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [uniqueJobs]);

  const yearOptions = useMemo(() => {
    const years = new Set();
    for (const j of uniqueJobs) {
      if (j.job_date && j.job_date.length >= 4) {
        years.add(j.job_date.slice(0, 4));
      }
    }
    return Array.from(years).sort((a, b) => b.localeCompare(a));
  }, [uniqueJobs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return uniqueJobs.filter((j) => {
      if (statusFilter !== 'ALL' && j.status !== statusFilter) return false;
      if (clientFilter !== 'ALL' && String(j.client_id) !== clientFilter) return false;
      if (yearFilter !== 'ALL' && (!j.job_date || j.job_date.slice(0, 4) !== yearFilter)) return false;
      if (monthFilter !== 'ALL' && (!j.job_date || j.job_date.slice(5, 7) !== monthFilter)) return false;
      if (dateFilter && j.job_date !== dateFilter) return false;
      if (q) {
        const hay = [
          j.primary_filename,
          j.client_name,
          j.event_name,
          j.date_folder,
          j.function_name,
          j.p_name,
          j.material,
          j.folder_material_type,
          j.remarks,
          j.job_date,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [uniqueJobs, statusFilter, clientFilter, yearFilter, monthFilter, dateFilter, search]);

  const pendingCount = uniqueJobs.filter((j) => j.status === 'Rate Verification Required').length;
  const hasActiveFilters =
    clientFilter !== 'ALL' ||
    yearFilter !== 'ALL' ||
    monthFilter !== 'ALL' ||
    Boolean(dateFilter) ||
    Boolean(search.trim());

  const exportUrl = useMemo(() => {
    const qs = new URLSearchParams();
    if (statusFilter && statusFilter !== 'ALL') qs.set('status', statusFilter);
    if (clientFilter && clientFilter !== 'ALL') qs.set('clientId', clientFilter);
    if (yearFilter && yearFilter !== 'ALL') qs.set('year', yearFilter);
    if (monthFilter && monthFilter !== 'ALL') qs.set('month', monthFilter);
    if (dateFilter) qs.set('date', dateFilter);
    if (search.trim()) qs.set('search', search.trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return `/api/jobs/export.xlsx${suffix}`;
  }, [statusFilter, clientFilter, yearFilter, monthFilter, dateFilter, search]);

  function clearAllFilters() {
    setClientFilter('ALL');
    setYearFilter('ALL');
    setMonthFilter('ALL');
    setDateFilter('');
    setSearch('');
  }

  async function handleSimulate(e) {
    e.preventDefault();
    const res = await api.simulateJob(simForm);
    setSimResult(res);
    onRefresh();
  }

  async function handleApplyRateMaster() {
    if (filtered.length === 0) return;
    setRecalculating(true);
    setRateSyncNotice('');
    try {
      const ids = filtered.map((j) => j.id);
      const res = await api.recalculateJobsFromRates(ids);
      setRateSyncNotice(
        `Applied Rate Master to ${res.updatedCount} job(s) and recalculated totals (${res.verificationRequiredCount} unmatched).`
      );
      onRefresh();
    } finally {
      setRecalculating(false);
    }
  }

  const topScrollRef = useRef(null);
  const tableScrollRef = useRef(null);
  const scrollingSourceRef = useRef(null);
  const [tableScrollWidth, setTableScrollWidth] = useState(0);

  useEffect(() => {
    const el = tableScrollRef.current;
    if (!el) return undefined;
    const syncWidth = () => setTableScrollWidth(el.scrollWidth || 0);
    syncWidth();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(syncWidth);
      ro.observe(el);
      if (el.firstElementChild) ro.observe(el.firstElementChild);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', syncWidth);
    return () => window.removeEventListener('resize', syncWidth);
  }, [filtered.length]);

  function handleTopScroll() {
    if (scrollingSourceRef.current === 'table') return;
    scrollingSourceRef.current = 'top';
    if (tableScrollRef.current && topScrollRef.current) {
      tableScrollRef.current.scrollLeft = topScrollRef.current.scrollLeft;
    }
    requestAnimationFrame(() => {
      scrollingSourceRef.current = null;
    });
  }

  function handleTableScroll() {
    if (scrollingSourceRef.current === 'top') return;
    scrollingSourceRef.current = 'table';
    if (topScrollRef.current && tableScrollRef.current) {
      topScrollRef.current.scrollLeft = tableScrollRef.current.scrollLeft;
    }
    requestAnimationFrame(() => {
      scrollingSourceRef.current = null;
    });
  }

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        {/* Top Row: Status Tabs + Test & Excel Export */}
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div className="flex flex-wrap items-center gap-2">
            {[
              { id: 'ALL', label: `All Jobs (${uniqueJobs.length})` },
              { id: 'Rate Verification Required', label: `Needs Verification (${pendingCount})` },
              { id: 'Auto-Billed', label: 'Auto-Billed' },
              { id: 'Verified', label: 'Verified' },
              { id: 'Voided', label: 'Voided' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => onStatusFilterChange(tab.id)}
                className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                  statusFilter === tab.id
                    ? tab.id === 'Rate Verification Required'
                      ? 'bg-amber-600 text-white'
                      : 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleApplyRateMaster}
              disabled={recalculating || filtered.length === 0}
              className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <Calculator className={`h-3.5 w-3.5 ${recalculating ? 'animate-spin' : ''}`} />
              {recalculating ? 'Calculating...' : 'Apply Rate Master'}
            </button>
            <a
              href={exportUrl}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" /> Export Excel ({filtered.length})
            </a>
            <button
              type="button"
              onClick={() => {
                setSimResult(null);
                setShowSimModal(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
            >
              <FlaskConical className="h-3.5 w-3.5" /> Test Job Detection
            </button>
          </div>
        </div>

        {rateSyncNotice && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-medium text-indigo-900">
            {rateSyncNotice}
          </div>
        )}

        {/* Filter Row: Client, Year, Month, Exact Date, Search */}
        <div className="grid grid-cols-1 gap-2.5 border-t border-slate-100 pt-3 sm:grid-cols-2 lg:grid-cols-6">
          <div className="relative lg:col-span-2">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search file, client, P Name, material..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-1.5 pr-3 pl-9 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-1.5">
            <Filter className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <select
              value={clientFilter}
              onChange={(e) => setClientFilter(e.target.value)}
              aria-label="Filter by Client Name"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-indigo-500 focus:bg-white focus:outline-none"
            >
              <option value="ALL">All Clients</option>
              {clientOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <select
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value)}
              aria-label="Filter by Year"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-indigo-500 focus:bg-white focus:outline-none"
            >
              <option value="ALL">All Years</option>
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </div>

          <div>
            <select
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              aria-label="Filter by Month"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-indigo-500 focus:bg-white focus:outline-none"
            >
              <option value="ALL">All Months</option>
              {MONTHS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <input
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              aria-label="Filter by Exact Date"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 focus:border-indigo-500 focus:bg-white focus:outline-none"
            />
            {hasActiveFilters && (
              <button
                type="button"
                onClick={clearAllFilters}
                title="Clear all filters"
                className="shrink-0 rounded-xl border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div
          ref={topScrollRef}
          onScroll={handleTopScroll}
          className="overflow-x-auto border-b border-slate-100 bg-slate-50/70"
        >
          <div style={{ width: `${tableScrollWidth}px`, height: '1px' }} />
        </div>
        <div ref={tableScrollRef} onScroll={handleTableScroll} className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">File</th>
                <th className="px-4 py-3">Client → Date/Month</th>
                <th className="px-4 py-3">Function Name</th>
                <th className="px-4 py-3">P Name & Material</th>
                <th className="px-4 py-3 text-right">H × W</th>
                <th className="px-4 py-3 text-right">Qty</th>
                <th className="px-4 py-3 text-right">Sq.Ft</th>
                <th className="px-4 py-3 text-right">Rate</th>
                <th className="px-4 py-3 text-right">Total Amount</th>
                <th className="px-4 py-3">Status & Notes</th>
                <th className="px-4 py-3">Remarks</th>
                <th className="px-5 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={13} className="px-5 py-10 text-center text-xs text-slate-400">
                    No matching print jobs found.
                  </td>
                </tr>
              ) : (
                filtered.map((j) => (
                  <tr key={j.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3 whitespace-nowrap font-mono text-xs text-slate-700 tabular-nums">
                      {j.job_date}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5 font-mono text-xs font-semibold text-slate-900">
                        <FileCode className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        <span>{j.primary_filename}</span>
                      </div>
                      {(j.files || []).length > 0 && (
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          {(j.files || []).map((f) => (
                            <span
                              key={f.id}
                              title={f.full_path}
                              className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-600"
                            >
                              {f.extension.replace('.', '').toUpperCase()}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <button
                        type="button"
                        onClick={() => onSelectClient(j.client_id)}
                        className="font-semibold text-indigo-600 hover:underline"
                      >
                        {j.client_name}
                      </button>
                      <div className="text-slate-500">{j.date_folder || j.event_name}</div>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {j.function_name ? (
                        <span className="inline-block rounded-md bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                          {j.function_name}
                        </span>
                      ) : (
                        <span className="text-slate-400">-</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="font-semibold text-slate-900">{j.p_name || j.material || '-'}</div>
                      {j.material && (
                        <div className="text-[11px] text-slate-500">Material: {j.material}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-slate-700">
                      {j.height && j.width ? `${j.height} × ${j.width}` : '-'}
                    </td>
                    <td className="px-4 py-3 text-right text-xs font-semibold tabular-nums text-slate-900">
                      {j.quantity || 0}
                    </td>
                    <td className="px-4 py-3 text-right text-xs tabular-nums text-slate-600">
                      {j.area_sqft > 0 ? `${j.area_sqft}` : '-'}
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
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                          j.status === 'Auto-Billed'
                            ? 'bg-emerald-50 text-emerald-700'
                            : j.status === 'Verified'
                              ? 'bg-sky-50 text-sky-700'
                              : j.status === 'Voided'
                                ? 'bg-slate-100 text-slate-500'
                                : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {j.status === 'Rate Verification Required' && <AlertTriangle className="h-3 w-3" />}
                        {j.status === 'Auto-Billed' && <CheckCircle2 className="h-3 w-3" />}
                        {j.status}
                      </span>
                      {j.verification_reason && (
                        <div className="mt-1 max-w-[220px] text-[11px] text-amber-700">
                          {j.verification_reason}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <RemarksCell job={j} onSaved={onRefresh} />
                    </td>
                    <td className="px-5 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => setEditingJob(j)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-indigo-300 hover:text-indigo-600"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        {j.status === 'Rate Verification Required' ? 'Verify' : 'Edit'}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Simulate / Test Detection Modal */}
      {showSimModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={handleSimulate}
            className="w-full max-w-md space-y-3 rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
          >
            <h3 className="text-base font-semibold text-slate-900">Simulate Folder Job Detection</h3>
            <p className="text-xs text-slate-500">
              Tests the exact D:\Printing Work pricing engine, Rate Master lookup, and CDR/PDF/JPG duplicate prevention.
            </p>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Client Folder</label>
              <input
                type="text"
                value={simForm.client_name}
                onChange={(e) => setSimForm({ ...simForm, client_name: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Event Folder</label>
              <input
                type="text"
                value={simForm.event_name}
                onChange={(e) => setSimForm({ ...simForm, event_name: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Job Filename</label>
              <input
                type="text"
                value={simForm.filename}
                onChange={(e) => setSimForm({ ...simForm, filename: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                required
              />
              <div className="mt-1.5 flex flex-wrap gap-1">
                {['2x2_Flex_Qty5.pdf', '2x2_Flex_Qty5.cdr', '2x3_Flex_Qty4.jpg', '4x8_Vinyl_Qty2.pdf', 'Wedding_Banner.pdf'].map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    onClick={() => setSimForm({ ...simForm, filename: sample })}
                    className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[10px] text-slate-600 hover:bg-slate-200"
                  >
                    {sample}
                  </button>
                ))}
              </div>
            </div>

            {simResult && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                <div>
                  Outcome: <strong className="uppercase">{simResult.outcome}</strong>
                </div>
                {simResult.job && (
                  <div className="mt-1 text-slate-600">
                    Status: <strong>{simResult.job.status}</strong> · Amount:{' '}
                    <strong>{formatINR(simResult.job.total_amount)}</strong>
                  </div>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowSimModal(false)}
                className="rounded-lg border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700"
              >
                Close
              </button>
              <button
                type="submit"
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                Run Detection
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
            onRefresh();
          }}
        />
      )}
    </div>
  );
}
