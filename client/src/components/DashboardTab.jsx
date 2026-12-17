import React, { useState } from 'react';
import {
  IndianRupee,
  Calendar,
  TrendingUp,
  Clock,
  AlertTriangle,
  Layers,
  FileCheck2,
  ArrowUpRight,
  Edit3,
} from 'lucide-react';
import { formatINR, formatNumber } from '../api';
import JobEditModal from './JobEditModal';

function StatCard({ title, value, subtitle, icon: Icon, tone = 'slate', onClick }) {
  const tones = {
    slate: 'bg-slate-100 text-slate-700',
    indigo: 'bg-indigo-50 text-indigo-600',
    emerald: 'bg-emerald-50 text-emerald-600',
    amber: 'bg-amber-50 text-amber-600',
    rose: 'bg-rose-50 text-rose-600',
    sky: 'bg-sky-50 text-sky-600',
  };

  return (
    <div
      onClick={onClick}
      className={`rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition ${
        onClick ? 'cursor-pointer hover:border-indigo-300 hover:shadow-sm' : ''
      }`}
    >
      <div className="flex items-start justify-between">
        <div>
          <p className="text-xs font-medium uppercase tracking-wider text-slate-500">{title}</p>
          <p className="mt-2 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">{value}</p>
          {subtitle && <p className="mt-1 text-xs text-slate-500">{subtitle}</p>}
        </div>
        <div className={`rounded-xl p-2.5 ${tones[tone] || tones.slate}`}>
          <Icon className="h-5 w-5" />
        </div>
      </div>
    </div>
  );
}

export default function DashboardTab({ data, rates = [], onSelectClient, onNavigate, onRefresh }) {
  const [editingJob, setEditingJob] = useState(null);

  if (!data) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
        Loading automatic billing dashboard...
      </div>
    );
  }

  const {
    kpis,
    client_sales,
    event_sales,
    material_sales,
    pending_verification_jobs,
    recent_jobs,
  } = data;

  const maxMaterialSale = Math.max(1, ...material_sales.map((m) => m.total_sales || 0));

  return (
    <div className="space-y-6">
      {/* Verification Alert Banner */}
      {kpis.verification_required_count > 0 && (
        <div className="flex flex-col justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-4 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div>
              <h3 className="text-sm font-semibold text-amber-950">
                {kpis.verification_required_count} Print Job(s) Require Rate Verification
              </h3>
              <p className="text-xs text-amber-800">
                Missing or ambiguous Rate Master match, size, or quantity. Review and approve rates so they appear in final invoices.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('jobs', { status: 'Rate Verification Required' })}
            className="shrink-0 rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700"
          >
            Review Queue
          </button>
        </div>
      )}

      {/* KPI Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <StatCard
          title="Today's New Billing"
          value={formatINR(kpis.today_billing)}
          subtitle={`${kpis.today_jobs_count} job(s) today`}
          icon={Calendar}
          tone="indigo"
        />
        <StatCard
          title="Monthly Billing"
          value={formatINR(kpis.monthly_billing)}
          subtitle={`${kpis.monthly_jobs_count} job(s) this month`}
          icon={TrendingUp}
          tone="sky"
        />
        <StatCard
          title="Pending Payments"
          value={formatINR(kpis.total_pending_payments)}
          subtitle={`Billed ${formatINR(kpis.total_billed)} | Paid ${formatINR(kpis.total_paid)}`}
          icon={Clock}
          tone="rose"
        />
        <StatCard
          title="Paid Invoices"
          value={String(kpis.invoices_paid_count)}
          subtitle={`Collected ${formatINR(kpis.invoices_paid_total)}`}
          icon={FileCheck2}
          tone="emerald"
          onClick={() => onNavigate('invoices')}
        />
        <StatCard
          title="Unpaid Invoices"
          value={String(kpis.invoices_unpaid_count)}
          subtitle={`Balance ${formatINR(kpis.invoices_unpaid_balance)}`}
          icon={IndianRupee}
          tone="amber"
          onClick={() => onNavigate('invoices')}
        />
        <StatCard
          title="Total Production"
          value={`${formatNumber(kpis.total_production_quantity)} pcs`}
          subtitle={`${formatNumber(kpis.total_production_area_sqft)} sq.ft total area`}
          icon={Layers}
          tone="slate"
        />
      </div>

      {/* Main Analytics Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Client-Wise Total Sales */}
        <div className="rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-2">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Client-Wise Total Sales</h2>
              <p className="text-xs text-slate-500">Click any client to open their full ledger & payment history</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('clients')}
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800"
            >
              All Clients <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-5 py-3">Client</th>
                  <th className="px-4 py-3 text-right">Jobs</th>
                  <th className="px-4 py-3 text-right">Total Sales</th>
                  <th className="px-4 py-3 text-right">Paid</th>
                  <th className="px-5 py-3 text-right">Remaining</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {client_sales.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-5 py-8 text-center text-xs text-slate-400">
                      No clients recorded yet. Drop files in D:\Printing Work or simulate a job to start.
                    </td>
                  </tr>
                ) : (
                  client_sales.slice(0, 8).map((c) => (
                    <tr
                      key={c.id}
                      onClick={() => onSelectClient(c.id)}
                      className="cursor-pointer transition hover:bg-indigo-50/40"
                    >
                      <td className="px-5 py-3 font-medium text-slate-900">{c.name}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-600">{c.job_count}</td>
                      <td className="px-4 py-3 text-right font-semibold tabular-nums text-slate-900">
                        {formatINR(c.total_sales)}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-emerald-700">
                        {formatINR(c.total_paid)}
                      </td>
                      <td
                        className={`px-5 py-3 text-right font-semibold tabular-nums ${
                          c.remaining_balance > 0 ? 'text-rose-600' : 'text-emerald-700'
                        }`}
                      >
                        {formatINR(c.remaining_balance)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Material-Wise Sales */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold text-slate-900">Material-Wise Sales</h2>
          <p className="text-xs text-slate-500">Revenue, quantity, and sq.ft across print media</p>

          <div className="mt-4 space-y-4">
            {material_sales.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">No material production yet.</div>
            ) : (
              material_sales.map((m) => {
                const pct = Math.max(4, Math.round(((m.total_sales || 0) / maxMaterialSale) * 100));
                return (
                  <div key={m.material} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-800">{m.material}</span>
                      <span className="font-bold tabular-nums text-slate-900">{formatINR(m.total_sales)}</span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full rounded-full bg-indigo-600 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-[11px] text-slate-500">
                      <span>{m.job_count} job(s) · {formatNumber(m.total_quantity)} qty</span>
                      <span>{formatNumber(m.total_area_sqft)} sq.ft</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Event-Wise Billing & Pending Verification */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Event-Wise Total Billing */}
        <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="border-b border-slate-100 px-5 py-4">
            <h2 className="text-base font-semibold text-slate-900">Event-Wise Total Billing</h2>
            <p className="text-xs text-slate-500">Detected event folders under each client</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs font-medium text-slate-500">
                <tr>
                  <th className="px-5 py-3">Client / Event</th>
                  <th className="px-4 py-3 text-right">Jobs</th>
                  <th className="px-4 py-3 text-right">Area (sq.ft)</th>
                  <th className="px-5 py-3 text-right">Billed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {event_sales.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-5 py-8 text-center text-xs text-slate-400">
                      No events detected yet.
                    </td>
                  </tr>
                ) : (
                  event_sales.slice(0, 8).map((ev) => (
                    <tr
                      key={ev.id}
                      onClick={() => onSelectClient(ev.client_id)}
                      className="cursor-pointer hover:bg-slate-50"
                    >
                      <td className="px-5 py-3">
                        <div className="font-medium text-slate-900">{ev.event_name}</div>
                        <div className="text-xs text-slate-500">{ev.client_name}</div>
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-600">{ev.job_count}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-slate-600">
                        {formatNumber(ev.total_area_sqft)}
                      </td>
                      <td className="px-5 py-3 text-right font-semibold tabular-nums text-slate-900">
                        {formatINR(ev.total_billing)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Recent Jobs / Pending Verification */}
        <div className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {pending_verification_jobs.length > 0 ? 'Needs Verification & Recent Jobs' : 'Recent Auto-Billed Jobs'}
              </h2>
              <p className="text-xs text-slate-500">Latest files processed from D:\Printing Work</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('jobs')}
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800"
            >
              All Jobs <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="divide-y divide-slate-100">
            {recent_jobs.length === 0 ? (
              <div className="px-5 py-8 text-center text-xs text-slate-400">
                No jobs processed yet.
              </div>
            ) : (
              recent_jobs.slice(0, 7).map((job) => (
                <div key={job.id} className="flex items-center justify-between gap-3 px-5 py-3 hover:bg-slate-50">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-mono text-xs font-semibold text-slate-900">
                        {job.primary_filename}
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          job.status === 'Auto-Billed'
                            ? 'bg-emerald-50 text-emerald-700'
                            : job.status === 'Verified'
                              ? 'bg-sky-50 text-sky-700'
                              : job.status === 'Voided'
                                ? 'bg-slate-100 text-slate-500'
                                : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {job.status}
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs text-slate-500">
                      {job.client_name} → {job.event_name} · {job.width && job.height ? `${job.width}x${job.height}` : '?'} {job.p_name || job.material || '?'}{job.material && job.p_name && job.material !== job.p_name ? ` (Material: ${job.material})` : ''} × {job.quantity || '?'}
                    </div>
                    {job.verification_reason && (
                      <div className="mt-0.5 text-[11px] text-amber-700">{job.verification_reason}</div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="text-sm font-bold tabular-nums text-slate-900">
                      {formatINR(job.total_amount)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditingJob(job)}
                      title="Edit or verify job"
                      className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:border-indigo-300 hover:text-indigo-600"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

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
