import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  LayoutDashboard,
  Tags,
  Users,
  Briefcase,
  FileText,
  FolderSync,
  Radio,
  RefreshCw,
  X,
} from 'lucide-react';
import { api } from './api';
import { resyncSavedFolder, clearSavedSyncedFolder } from './folderSync';
import DashboardTab from './components/DashboardTab';
import RateMasterTab from './components/RateMasterTab';
import ClientsLedgerTab from './components/ClientsLedgerTab';
import JobsQueueTab from './components/JobsQueueTab';
import InvoicesTab from './components/InvoicesTab';
import MonitorSettingsTab from './components/MonitorSettingsTab';

const TABS = [
  { id: 'dashboard', label: 'Billing Dashboard', icon: LayoutDashboard },
  { id: 'rates', label: 'Rate Master', icon: Tags },
  { id: 'clients', label: 'Clients & Ledger', icon: Users },
  { id: 'jobs', label: 'Jobs & Verification', icon: Briefcase },
  { id: 'invoices', label: 'Invoices (PDF)', icon: FileText },
  { id: 'monitor', label: 'D:\\ Monitor & Settings', icon: FolderSync },
];

export default function App() {
  const [activeTab, setActiveTab] = useState('dashboard');
  const [dashboard, setDashboard] = useState(null);
  const [rates, setRates] = useState([]);
  const [clients, setClients] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [monitorStatus, setMonitorStatus] = useState(null);

  const [selectedClientId, setSelectedClientId] = useState(null);
  const [jobStatusFilter, setJobStatusFilter] = useState('ALL');
  const [liveConnected, setLiveConnected] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncedFolderInfo, setSyncedFolderInfo] = useState(null);
  const didInitialAutoSyncRef = useRef(false);

  const loadAll = useCallback(async () => {
    setSyncing(true);
    try {
      const [dashRes, ratesRes, clientsRes, jobsRes, invRes, monRes] = await Promise.all([
        api.getDashboard(),
        api.getRates(),
        api.getClients(),
        api.getJobs(),
        api.getInvoices(),
        api.getMonitorStatus(),
      ]);
      setDashboard(dashRes);
      setRates(ratesRes.rates || []);
      setClients(clientsRes.clients || []);
      setJobs(jobsRes.jobs || []);
      setInvoices(invRes.invoices || []);
      setMonitorStatus(monRes);
      return monRes;
    } catch (err) {
      console.error('Failed loading data:', err);
      return null;
    } finally {
      setSyncing(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      const monRes = await loadAll();
      if (!active || didInitialAutoSyncRef.current) return;
      didInitialAutoSyncRef.current = true;

      if (monRes?.runtime?.isCloud) {
        const resync = await resyncSavedFolder({ interactive: false });
        if (!active) return;
        if (resync.synced) {
          setSyncedFolderInfo({ folderName: resync.folderName, needsPermission: false });
          await loadAll();
        } else if (resync.hasHandle && resync.needsPermission) {
          setSyncedFolderInfo({ folderName: resync.folderName, needsPermission: true });
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [loadAll]);

  const handleRefresh = useCallback(async () => {
    setSyncing(true);
    try {
      if (monitorStatus?.runtime?.isCloud) {
        const resync = await resyncSavedFolder({ interactive: true });
        if (resync.synced) {
          setSyncedFolderInfo({ folderName: resync.folderName, needsPermission: false });
        } else if (resync.hasHandle && resync.needsPermission) {
          setSyncedFolderInfo({ folderName: resync.folderName, needsPermission: true });
        }
      } else {
        await api.scanFolder().catch(() => null);
      }
    } finally {
      await loadAll();
    }
  }, [loadAll, monitorStatus]);

  const refreshBillingData = useCallback(async () => {
    try {
      const [dashRes, ratesRes, clientsRes, jobsRes, invRes] = await Promise.all([
        api.getDashboard(),
        api.getRates(),
        api.getClients(),
        api.getJobs(),
        api.getInvoices(),
      ]);
      setDashboard(dashRes);
      setRates(ratesRes.rates || []);
      setClients(clientsRes.clients || []);
      setJobs(jobsRes.jobs || []);
      setInvoices(invRes.invoices || []);
    } catch (err) {
      console.error('Failed refreshing data:', err);
    }
  }, []);

  // Real-time SSE connection only when running locally (Vercel serverless uses persistent Blob DB)
  useEffect(() => {
    if (!monitorStatus || monitorStatus?.runtime?.isCloud) {
      setLiveConnected(false);
      return undefined;
    }
    const es = new EventSource('/api/monitor/stream');
    es.onopen = () => setLiveConnected(true);
    es.onerror = () => setLiveConnected(false);
    es.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type && msg.type !== 'connected') {
          loadAll();
        }
      } catch {
        // ignore keepalive/malformed
      }
    };
    return () => {
      es.close();
    };
  }, [loadAll, monitorStatus?.runtime?.isCloud]);

  const handleUnsyncFromHeader = useCallback(async () => {
    if (
      !window.confirm(
        'Remove synced folder and delete all synced folder jobs/clients from the website? Your original PC files will NOT be deleted.'
      )
    ) {
      return;
    }
    setSyncing(true);
    try {
      await api.unsyncFolder();
      await clearSavedSyncedFolder();
      setSyncedFolderInfo(null);
    } finally {
      await loadAll();
    }
  }, [loadAll]);

  function handleNavigate(tabId, opts = {}) {
    if (opts.status) setJobStatusFilter(opts.status);
    setActiveTab(tabId);
  }

  function handleSelectClient(clientId) {
    setSelectedClientId(clientId);
    setActiveTab('clients');
  }

  const pendingVerificationCount = dashboard?.kpis?.verification_required_count || 0;

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-900 font-bold text-sky-400 shadow-sm">
              AV
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-slate-900 sm:text-lg">
                {monitorStatus?.settings?.business_name || 'AV Advertising'}
              </h1>
              <p className="text-[11px] text-slate-500">
                Automatic Client-Wise Pricing, Ledger & D:\Printing Work Billing Engine
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {syncedFolderInfo?.folderName && (
              <div
                className={`hidden items-center overflow-hidden rounded-full text-xs font-medium sm:inline-flex ${
                  syncedFolderInfo.needsPermission
                    ? 'bg-amber-100 text-amber-800 ring-1 ring-amber-300'
                    : 'bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200'
                }`}
              >
                <button
                  type="button"
                  onClick={handleRefresh}
                  disabled={syncing}
                  title="Re-scan synced folder from this PC"
                  className="inline-flex items-center gap-1.5 py-1 pr-2 pl-3 hover:opacity-80 disabled:opacity-50"
                >
                  <FolderSync className="h-3.5 w-3.5" />
                  {syncedFolderInfo.needsPermission
                    ? `Sync Folder: ${syncedFolderInfo.folderName}`
                    : `Synced: ${syncedFolderInfo.folderName}`}
                </button>
                <button
                  type="button"
                  onClick={handleUnsyncFromHeader}
                  disabled={syncing}
                  title="Remove synced folder & clear synced data from website"
                  className="border-l border-current/20 py-1 pr-2.5 pl-1.5 hover:bg-rose-100 hover:text-rose-700 disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            <span
              className={`hidden items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium sm:inline-flex ${
                monitorStatus?.runtime?.isCloud || liveConnected
                  ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                  : 'bg-slate-100 text-slate-500'
              }`}
            >
              <Radio
                className={`h-3.5 w-3.5 ${
                  monitorStatus?.runtime?.isCloud || liveConnected ? 'animate-pulse text-emerald-600' : ''
                }`}
              />
              {monitorStatus?.runtime?.isCloud
                ? 'Cloud DB Synced'
                : liveConnected
                  ? 'Live DB Sync'
                  : 'Connecting...'}
            </span>
            <button
              type="button"
              onClick={handleRefresh}
              disabled={syncing}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <nav className="-mb-px flex gap-1 overflow-x-auto">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex shrink-0 items-center gap-2 border-b-2 px-3.5 py-2.5 text-xs font-semibold transition sm:text-sm ${
                    isActive
                      ? 'border-indigo-600 text-indigo-600'
                      : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{tab.label}</span>
                  {tab.id === 'jobs' && pendingVerificationCount > 0 && (
                    <span className="rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white">
                      {pendingVerificationCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {activeTab === 'dashboard' && (
          <DashboardTab
            data={dashboard}
            rates={rates}
            onSelectClient={handleSelectClient}
            onNavigate={handleNavigate}
            onRefresh={refreshBillingData}
          />
        )}

        {activeTab === 'rates' && (
          <RateMasterTab rates={rates} onRefresh={refreshBillingData} />
        )}

        {activeTab === 'clients' && (
          <ClientsLedgerTab
            clients={clients}
            rates={rates}
            selectedClientId={selectedClientId}
            onSelectClient={setSelectedClientId}
            onRefresh={refreshBillingData}
            onInvoiceGenerated={() => setActiveTab('invoices')}
          />
        )}

        {activeTab === 'jobs' && (
          <JobsQueueTab
            jobs={jobs}
            rates={rates}
            statusFilter={jobStatusFilter}
            onStatusFilterChange={setJobStatusFilter}
            onRefresh={refreshBillingData}
            onSelectClient={handleSelectClient}
          />
        )}

        {activeTab === 'invoices' && (
          <InvoicesTab
            invoices={invoices}
            clients={clients}
            onRefresh={refreshBillingData}
          />
        )}

        {activeTab === 'monitor' && (
          <MonitorSettingsTab
            monitorStatus={monitorStatus}
            onRefresh={loadAll}
            onFolderSynced={setSyncedFolderInfo}
          />
        )}
      </main>
    </div>
  );
}
