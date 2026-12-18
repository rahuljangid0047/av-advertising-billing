import React, { useState, useEffect, useRef } from 'react';
import { FolderSync, FolderOpen, Save, RefreshCw, CheckCircle2, AlertCircle, Terminal, Trash2 } from 'lucide-react';
import { api } from '../api';
import {
  pickDirectoryHandle,
  syncDirectoryHandleToServer,
  syncInputFileListToServer,
  resyncSavedFolder,
  getSavedFolderMeta,
  clearSavedSyncedFolder,
} from '../folderSync';

export default function MonitorSettingsTab({ monitorStatus, onRefresh, onFolderSynced }) {
  const initialMeta = getSavedFolderMeta();
  const [form, setForm] = useState({
    watch_folder: initialMeta?.watchFolder || 'D:\\Printing Work',
    business_name: 'AV Advertising',
    business_tagline: '',
    business_phone: '',
    business_email: '',
    business_address: '',
    business_gstin: '',
    invoice_prefix: 'AV',
  });
  const [saving, setSaving] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [browserSyncedActive, setBrowserSyncedActive] = useState(Boolean(initialMeta?.handlePersisted));
  const [message, setMessage] = useState('');
  const folderInputRef = useRef(null);
  const lastServerWatchFolderRef = useRef(null);

  useEffect(() => {
    if (monitorStatus?.settings) {
      const serverWatch = monitorStatus.settings.watch_folder || 'D:\\Printing Work';
      const savedMeta = getSavedFolderMeta();
      const effectiveWatch =
        monitorStatus?.runtime?.isCloud &&
        serverWatch === 'D:\\Printing Work' &&
        savedMeta?.watchFolder
          ? savedMeta.watchFolder
          : serverWatch;
      const watchChanged = lastServerWatchFolderRef.current !== effectiveWatch;
      if (watchChanged) {
        lastServerWatchFolderRef.current = effectiveWatch;
      }
      setForm((prev) => ({
        watch_folder: watchChanged ? effectiveWatch : prev.watch_folder,
        business_name: monitorStatus.settings.business_name || 'AV Advertising',
        business_tagline: monitorStatus.settings.business_tagline || '',
        business_phone: monitorStatus.settings.business_phone || '',
        business_email: monitorStatus.settings.business_email || '',
        business_address: monitorStatus.settings.business_address || '',
        business_gstin: monitorStatus.settings.business_gstin || '',
        invoice_prefix: monitorStatus.settings.invoice_prefix || 'AV',
      }));
    }
  }, [monitorStatus]);

  async function handleSaveSettings(e) {
    e.preventDefault();
    setSaving(true);
    setMessage('');
    try {
      await api.updateSettings(form);
      lastServerWatchFolderRef.current = form.watch_folder;
      setMessage('Settings saved successfully.');
      onRefresh();
    } catch (err) {
      setMessage(err.message || 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  }

  function applySyncedResult(res) {
    const s = res.summary;
    const savedPath = res.watchFolder || res.folderName;
    lastServerWatchFolderRef.current = savedPath;
    setForm((prev) => ({ ...prev, watch_folder: savedPath }));
    setBrowserSyncedActive(true);
    if (typeof onFolderSynced === 'function') {
      onFolderSynced({ folderName: res.folderName, needsPermission: false });
    }
    setMessage(
      `Folder "${res.folderName}" synced & remembered on this PC: ${s.scanned} file(s) scanned, ${s.clientsTotal} client(s), ${s.created} new job(s), ${s.deleted || 0} removed, ${s.duplicateFormat} additional format(s) linked.`
    );
  }

  async function handleScanNow() {
    setScanning(true);
    setMessage('');
    try {
      if (monitorStatus?.runtime?.isCloud) {
        const resync = await resyncSavedFolder({
          interactive: true,
          preferredWatchFolder: form.watch_folder,
        });
        if (resync.synced) {
          applySyncedResult(resync);
          onRefresh();
          return;
        }
        if (resync.error) {
          setMessage(resync.error);
        }
        // No saved handle yet (or permission skipped) -> trigger folder picker right away
        setScanning(false);
        await handleSelectFolder();
        return;
      }

      const res = await api.scanFolder({ watch_folder: form.watch_folder });
      const s = res.summary;
      if (!s.exists) {
        setMessage(`Folder not found on this PC: ${res.watchFolder}`);
      } else {
        lastServerWatchFolderRef.current = res.watchFolder;
        setMessage(
          `Scan complete: ${s.scanned} file(s) checked, ${s.created} new job(s), ${s.duplicateFormat} additional format(s) linked.`
        );
      }
      onRefresh();
    } catch (err) {
      setMessage(err.message || 'Scan failed.');
    } finally {
      setScanning(false);
    }
  }

  async function handleSelectFolder() {
    setMessage('');
    if (monitorStatus?.runtime?.canBrowseLocal) {
      setBrowsing(true);
      try {
        const res = await api.browseFolder({ initial_path: form.watch_folder });
        if (res.cancelled || !res.path) {
          return;
        }
        lastServerWatchFolderRef.current = res.path;
        setForm((prev) => ({ ...prev, watch_folder: res.path }));
        setScanning(true);
        const scanRes = await api.scanFolder({ watch_folder: res.path });
        const s = scanRes.summary;
        if (s.exists) {
          setMessage(
            `Selected & scanned "${res.path}": ${s.scanned} file(s) checked, ${s.created} new job(s), ${s.duplicateFormat} additional format(s) linked.`
          );
        } else {
          setMessage(`Selected folder "${res.path}", but it could not be accessed.`);
        }
        onRefresh();
        return;
      } catch {
        // Fallback to browser directory picker if native dialog is unavailable
      } finally {
        setBrowsing(false);
        setScanning(false);
      }
    }

    // Try modern persistent File System Access API (remembers folder handle on this PC)
    const picked = await pickDirectoryHandle();
    if (picked.status === 'cancelled') {
      return;
    }
    if (picked.status === 'ok' && picked.handle) {
      setScanning(true);
      try {
        const syncRes = await syncDirectoryHandleToServer(picked.handle, form.watch_folder);
        applySyncedResult(syncRes);
        onRefresh();
      } catch (err) {
        setMessage(err.message || 'Failed scanning selected folder.');
      } finally {
        setScanning(false);
      }
      return;
    }

    // Fallback to <input webkitdirectory> if showDirectoryPicker is unavailable
    if (folderInputRef.current) {
      folderInputRef.current.value = '';
      folderInputRef.current.click();
    }
  }

  async function handleBrowserFolderPicked(e) {
    const fileList = Array.from(e.target.files || []);
    if (fileList.length === 0) return;

    setScanning(true);
    setMessage('');
    try {
      const syncRes = await syncInputFileListToServer(fileList, form.watch_folder);
      if (syncRes.synced) {
        applySyncedResult(syncRes);
        onRefresh();
      }
    } catch (err) {
      setMessage(err.message || 'Failed syncing selected folder.');
    } finally {
      setScanning(false);
      if (folderInputRef.current) folderInputRef.current.value = '';
    }
  }

  async function handleRemoveSyncedFolder() {
    if (
      !window.confirm(
        'Remove synced folder and delete all synced folder jobs/clients from the website? Your original files on PC will NOT be deleted.'
      )
    ) {
      return;
    }
    setRemoving(true);
    setMessage('');
    try {
      const res = await api.unsyncFolder();
      await clearSavedSyncedFolder();
      const resetPath = res.watchFolder || 'D:\\Printing Work';
      lastServerWatchFolderRef.current = resetPath;
      setForm((prev) => ({ ...prev, watch_folder: resetPath }));
      setBrowserSyncedActive(false);
      if (typeof onFolderSynced === 'function') {
        onFolderSynced(null);
      }
      setMessage(
        `Synced folder removed: ${res.deletedJobs || 0} synced job(s) and ${res.deletedClients || 0} client(s) removed from website.`
      );
      onRefresh();
    } catch (err) {
      setMessage(err.message || 'Failed removing synced folder.');
    } finally {
      setRemoving(false);
    }
  }

  const watcher = monitorStatus?.watcher;
  const isCloud = Boolean(monitorStatus?.runtime?.isCloud);
  const folderReady = Boolean(watcher?.folderExists || browserSyncedActive);
  const logs = monitorStatus?.logs || [];

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Settings Form */}
      <div className="space-y-5 lg:col-span-5">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FolderSync className="h-5 w-5 text-indigo-600" />
              <h2 className="text-base font-semibold text-slate-900">Folder Monitor & Business Info</h2>
            </div>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                folderReady
                  ? 'bg-emerald-50 text-emerald-700'
                  : 'bg-amber-100 text-amber-800'
              }`}
            >
              {folderReady ? (
                <>
                  <CheckCircle2 className="h-3 w-3" /> {browserSyncedActive && isCloud ? 'Folder Synced' : 'Folder Ready'}
                </>
              ) : isCloud ? (
                <>
                  <AlertCircle className="h-3 w-3" /> Select Folder on PC
                </>
              ) : (
                <>
                  <AlertCircle className="h-3 w-3" /> Folder Not Found
                </>
              )}
            </span>
          </div>

          {message && (
            <div className="mt-3 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs text-indigo-900">
              {message}
            </div>
          )}

          <input
            ref={folderInputRef}
            type="file"
            webkitdirectory=""
            directory=""
            multiple
            className="hidden"
            onChange={handleBrowserFolderPicked}
          />

          <form onSubmit={handleSaveSettings} className="mt-4 space-y-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Monitored Printing Folder Path</label>
              <div className="flex flex-wrap gap-2 sm:flex-nowrap">
                <input
                  type="text"
                  value={form.watch_folder}
                  onChange={(e) => setForm({ ...form, watch_folder: e.target.value })}
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
                  required
                />
                <button
                  type="button"
                  onClick={handleSelectFolder}
                  disabled={browsing || scanning}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-indigo-600" />
                  {browsing ? 'Opening...' : 'Select Folder'}
                </button>
                <button
                  type="button"
                  onClick={handleScanNow}
                  disabled={scanning || browsing || removing}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
                  Scan Now
                </button>
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-slate-500">
                  Expected folder layout: <code className="rounded bg-slate-100 px-1">D:\Printing Work\&lt;Client&gt;\&lt;Event&gt;\2x2_Flex_Qty5.pdf</code>
                </p>
                <button
                  type="button"
                  onClick={handleRemoveSyncedFolder}
                  disabled={removing || scanning || browsing}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {removing ? 'Removing...' : 'Remove Synced Folder'}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-2">
              <div className="col-span-2 sm:col-span-1">
                <label className="mb-1 block text-xs font-medium text-slate-700">Business Name</label>
                <input
                  type="text"
                  value={form.business_name}
                  onChange={(e) => setForm({ ...form, business_name: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  required
                />
              </div>
              <div className="col-span-2 sm:col-span-1">
                <label className="mb-1 block text-xs font-medium text-slate-700">Invoice Prefix</label>
                <input
                  type="text"
                  value={form.invoice_prefix}
                  onChange={(e) => setForm({ ...form, invoice_prefix: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
                />
              </div>
              <div className="col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-700">Tagline</label>
                <input
                  type="text"
                  value={form.business_tagline}
                  onChange={(e) => setForm({ ...form, business_tagline: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Phone</label>
                <input
                  type="text"
                  value={form.business_phone}
                  onChange={(e) => setForm({ ...form, business_phone: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700">Email</label>
                <input
                  type="text"
                  value={form.business_email}
                  onChange={(e) => setForm({ ...form, business_email: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div className="col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-700">Office Address</label>
                <input
                  type="text"
                  value={form.business_address}
                  onChange={(e) => setForm({ ...form, business_address: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div className="col-span-2">
                <label className="mb-1 block text-xs font-medium text-slate-700">GSTIN (optional)</label>
                <input
                  type="text"
                  value={form.business_gstin}
                  onChange={(e) => setForm({ ...form, business_gstin: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {saving ? 'Saving...' : 'Save Settings'}
            </button>
          </form>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-slate-900 p-5 text-xs text-slate-300">
          <div className="flex items-center gap-2 font-semibold text-white">
            <Terminal className="h-4 w-4 text-sky-400" /> Windows Folder Agent Command
          </div>
          <p className="mt-1.5 text-slate-400">
            Run the Windows monitoring agent alongside the website (both share <code className="text-sky-300">data/av_advertising.db</code>):
          </p>
          <pre className="mt-2.5 overflow-x-auto rounded-lg bg-slate-950 p-3 font-mono text-[11px] text-sky-300">
{`node agent/monitor.js\n# or run start-av-billing.bat`}
          </pre>
        </div>
      </div>

      {/* Live Monitor Activity Log */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-7">
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">Monitor Activity Log</h2>
          <p className="text-xs text-slate-500">
            Real-time audit trail of detected jobs, duplicate format prevention (CDR/PDF/JPG/PNG), and verification events
          </p>
        </div>
        <div className="max-h-[620px] divide-y divide-slate-100 overflow-y-auto">
          {logs.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">No monitor events logged yet.</div>
          ) : (
            logs.map((log) => (
              <div key={log.id} className="px-5 py-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                      log.event_type === 'detected'
                        ? 'bg-emerald-50 text-emerald-700'
                        : log.event_type === 'duplicate_format'
                          ? 'bg-sky-50 text-sky-700'
                          : log.event_type === 'verification_required'
                            ? 'bg-amber-100 text-amber-800'
                            : log.event_type === 'error'
                              ? 'bg-rose-50 text-rose-700'
                              : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {log.event_type.replace('_', ' ')}
                  </span>
                  <span className="text-[11px] tabular-nums text-slate-400">
                    {new Date(log.created_at).toLocaleString()}
                  </span>
                </div>
                <div className="mt-1 font-medium text-slate-800">{log.message}</div>
                {log.file_path && (
                  <div className="mt-0.5 truncate font-mono text-[10px] text-slate-400">{log.file_path}</div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
