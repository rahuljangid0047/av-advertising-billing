import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  FolderPlus,
  RefreshCw,
  Search,
  Folder,
  FolderOpen,
  ChevronRight,
  ChevronDown,
  FileSpreadsheet,
  FileText,
  FileImage,
  FileVideo,
  File,
  ArrowUpDown,
  AlertTriangle,
  ShieldCheck,
  Trash2,
  HardDrive,
  Laptop,
  Globe,
} from 'lucide-react';
import { createLocalFolderClient } from '../api';

const FILE_CATEGORIES = [
  'ALL',
  'Excel',
  'CSV',
  'PDF',
  'Word',
  'Images',
  'Videos',
  'Other files',
];

function formatBytes(bytes) {
  const num = Number(bytes) || 0;
  if (num < 1024) return `${num} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = num / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(val >= 100 ? 0 : val >= 10 ? 1 : 2)} ${units[idx]}`;
}

function formatDate(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

function getFileIcon(fileType) {
  switch (fileType) {
    case 'Excel':
    case 'CSV':
      return <FileSpreadsheet className="h-4 w-4 text-emerald-600" />;
    case 'PDF':
      return <FileText className="h-4 w-4 text-rose-600" />;
    case 'Word':
      return <FileText className="h-4 w-4 text-sky-600" />;
    case 'Images':
      return <FileImage className="h-4 w-4 text-indigo-600" />;
    case 'Videos':
      return <FileVideo className="h-4 w-4 text-purple-600" />;
    default:
      return <File className="h-4 w-4 text-slate-500" />;
  }
}

function FolderTreeNode({
  node,
  childrenMap,
  selectedFolderPath,
  expandedPaths,
  onToggleExpand,
  onSelectFolder,
  depth = 0,
}) {
  const children = childrenMap.get(node.full_path_normalized) || [];
  const isExpanded = expandedPaths.has(node.full_path_normalized);
  const isSelected = selectedFolderPath === node.full_path_normalized;

  return (
    <div>
      <div
        className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs transition ${
          isSelected
            ? 'bg-indigo-50 font-semibold text-indigo-700'
            : 'text-slate-700 hover:bg-slate-100'
        }`}
        style={{ paddingLeft: `${depth * 14 + 8}px` }}
        onClick={() => onSelectFolder(node.full_path_normalized)}
      >
        {children.length > 0 ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand(node.full_path_normalized);
            }}
            className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
          >
            {isExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </button>
        ) : (
          <span className="w-4 shrink-0" />
        )}
        {isExpanded || isSelected ? (
          <FolderOpen className="h-4 w-4 shrink-0 text-amber-500" />
        ) : (
          <Folder className="h-4 w-4 shrink-0 text-amber-500" />
        )}
        <span className="truncate">{node.folder_name}</span>
      </div>
      {isExpanded &&
        children.map((child) => (
          <FolderTreeNode
            key={child.full_path_normalized}
            node={child}
            childrenMap={childrenMap}
            selectedFolderPath={selectedFolderPath}
            expandedPaths={expandedPaths}
            onToggleExpand={onToggleExpand}
            onSelectFolder={onSelectFolder}
            depth={depth + 1}
          />
        ))}
    </div>
  );
}

export default function LocalFolderScannerTab({ onBillingSynced }) {
  const [connectionMode, setConnectionMode] = useState('local'); // local | agent
  const [agentUrl, setAgentUrl] = useState('http://127.0.0.1:4545');
  const [agentToken, setAgentToken] = useState('');
  const [showAgentInfo, setShowAgentInfo] = useState(false);
  const [autoSyncBilling, setAutoSyncBilling] = useState(true);
  const [syncingBilling, setSyncingBilling] = useState(false);

  const client = useMemo(
    () => createLocalFolderClient({ mode: connectionMode, agentUrl, agentToken }),
    [connectionMode, agentUrl, agentToken]
  );

  const [folderInput, setFolderInput] = useState('D:\\Business Data');
  const [connectedFolders, setConnectedFolders] = useState([]);
  const [activeFolderId, setActiveFolderId] = useState(null);
  const [folderData, setFolderData] = useState(null);

  const [selectedFolderPath, setSelectedFolderPath] = useState('');
  const [includeSubfolders, setIncludeSubfolders] = useState(true);
  const [expandedPaths, setExpandedPaths] = useState(new Set());

  const [search, setSearch] = useState('');
  const [fileType, setFileType] = useState('ALL');
  const [sortBy, setSortBy] = useState('file_name');
  const [sortDir, setSortDir] = useState('asc');

  const [connecting, setConnecting] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [loadingData, setLoadingData] = useState(false);
  const [error, setError] = useState('');
  const [scanNotice, setScanNotice] = useState('');

  const loadConnectedList = useCallback(async () => {
    try {
      const res = await client.listFolders();
      const list = res.folders || [];
      setConnectedFolders(list);
      if (list.length > 0 && !activeFolderId) {
        setActiveFolderId(list[0].id);
      }
    } catch (err) {
      if (connectionMode === 'agent') {
        setError(err.message);
      }
    }
  }, [client, activeFolderId, connectionMode]);

  useEffect(() => {
    loadConnectedList();
  }, [loadConnectedList]);

  const loadFolderData = useCallback(
    async (folderId, opts = {}) => {
      if (!folderId) {
        setFolderData(null);
        return;
      }
      setLoadingData(true);
      try {
        const res = await client.getFolderData(folderId, {
          search: opts.search !== undefined ? opts.search : search,
          fileType: opts.fileType !== undefined ? opts.fileType : fileType,
          folderPath: opts.folderPath !== undefined ? opts.folderPath : selectedFolderPath,
          includeSubfolders:
            (opts.includeSubfolders !== undefined ? opts.includeSubfolders : includeSubfolders) ? '1' : '0',
          sortBy: opts.sortBy !== undefined ? opts.sortBy : sortBy,
          sortDir: opts.sortDir !== undefined ? opts.sortDir : sortDir,
        });
        setFolderData(res);
        setError('');
        // Expand root folder automatically on first load
        if (res.folders && res.folders.length > 0) {
          setExpandedPaths((prev) => {
            if (prev.size > 0) return prev;
            const next = new Set();
            next.add(res.folders[0].full_path_normalized);
            return next;
          });
        }
      } catch (err) {
        setError(err.message);
      } finally {
        setLoadingData(false);
      }
    },
    [client, search, fileType, selectedFolderPath, includeSubfolders, sortBy, sortDir]
  );

  useEffect(() => {
    if (activeFolderId) {
      loadFolderData(activeFolderId);
    } else {
      setFolderData(null);
    }
  }, [activeFolderId, loadFolderData]);

  async function runBillingSync(folderId, prefixMsg = '') {
    setSyncingBilling(true);
    try {
      const syncRes = await client.syncBilling(folderId, { set_as_watch_folder: true });
      const sr = syncRes.syncResult;
      const syncText = `Synced ${sr.clientsTotal} client(s) (${sr.clientsCreated} new), ${sr.dateFoldersDetected} date/month folder(s), ${sr.created} new job(s).`;
      setScanNotice(prefixMsg ? `${prefixMsg} | ${syncText}` : syncText);
      if (typeof onBillingSynced === 'function') {
        onBillingSynced();
      }
    } finally {
      setSyncingBilling(false);
    }
  }

  async function handleConnect(e) {
    e.preventDefault();
    setConnecting(true);
    setError('');
    setScanNotice('');
    try {
      const res = await client.connectFolder(folderInput);
      const newId = res.folder.id;
      setActiveFolderId(newId);
      setSelectedFolderPath('');
      setExpandedPaths(new Set(res.folders?.[0] ? [res.folders[0].full_path_normalized] : []));
      setFolderData(res);
      const baseMsg = `Connected "${res.folder.root_path}" — ${res.summary.totalFiles} file(s) across ${res.summary.totalFolders} folder(s).`;
      if (autoSyncBilling && connectionMode === 'local') {
        await runBillingSync(newId, baseMsg);
      } else {
        setScanNotice(baseMsg);
      }
      await loadConnectedList();
    } catch (err) {
      setError(err.message);
    } finally {
      setConnecting(false);
    }
  }

  async function handleRescan() {
    if (!activeFolderId) return;
    setRescanning(true);
    setError('');
    setScanNotice('');
    try {
      const res = await client.rescanFolder(activeFolderId, {
        search,
        fileType,
        folderPath: selectedFolderPath,
        includeSubfolders: includeSubfolders ? '1' : '0',
        sortBy,
        sortDir,
      });
      setFolderData(res);
      const s = res.summary;
      const baseMsg = `Rescan complete: +${s.added} added, ${s.modified} modified, -${s.deleted} deleted (${s.totalFiles} total files).`;
      if (autoSyncBilling && connectionMode === 'local') {
        await runBillingSync(activeFolderId, baseMsg);
      } else {
        setScanNotice(baseMsg);
      }
      await loadConnectedList();
    } catch (err) {
      setError(err.message);
    } finally {
      setRescanning(false);
    }
  }

  async function handleDisconnect(id) {
    if (!window.confirm('Disconnect this folder from the scanner? Original files on disk will NOT be modified or deleted.')) {
      return;
    }
    await client.disconnectFolder(id);
    if (activeFolderId === id) {
      setActiveFolderId(null);
      setFolderData(null);
      setSelectedFolderPath('');
    }
    setScanNotice('Folder disconnected from scanner index.');
    await loadConnectedList();
  }

  function handleSort(column) {
    if (sortBy === column) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(column);
      setSortDir('asc');
    }
  }

  function handleToggleExpand(normPath) {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(normPath)) next.delete(normPath);
      else next.add(normPath);
      return next;
    });
  }

  // Build hierarchical tree structure from scanned_folders
  const { rootNode, childrenMap } = useMemo(() => {
    const folders = folderData?.folders || [];
    const map = new Map();
    let root = null;
    for (const f of folders) {
      if (f.depth === 0) {
        root = f;
      } else {
        if (!map.has(f.parent_path)) map.set(f.parent_path, []);
        map.get(f.parent_path).push(f);
      }
    }
    return { rootNode: root, childrenMap: map };
  }, [folderData]);

  const countsByType = folderData?.countsByType || {};
  const activeFolder = folderData?.folder;
  const skippedErrors = activeFolder?.last_scan_summary?.errors || [];

  return (
    <div className="space-y-5">
      {/* Top Connect Folder Bar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div className="flex items-center gap-2.5">
            <div className="rounded-xl bg-indigo-50 p-2 text-indigo-600">
              <HardDrive className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Local Folder Connection & Automatic Data Scanner
              </h2>
              <p className="text-xs text-slate-500">
                Enter any authorized Windows folder path (e.g. <code className="rounded bg-slate-100 px-1">D:\Business Data</code>) to recursively scan folders & files in read-only mode.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowAgentInfo(!showAgentInfo)}
            className="inline-flex items-center gap-1.5 self-start rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            {connectionMode === 'local' ? <Laptop className="h-3.5 w-3.5 text-emerald-600" /> : <Globe className="h-3.5 w-3.5 text-indigo-600" />}
            {connectionMode === 'local' ? 'Mode: Local Server' : 'Mode: Online Local-Agent'}
          </button>
        </div>

        {/* Optional Online-Hosted Local Agent Configuration */}
        {showAgentInfo && (
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-slate-800">
                Hosting Mode (Local vs. Online Cloud Server)
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setConnectionMode('local');
                    setActiveFolderId(null);
                  }}
                  className={`rounded-lg px-2.5 py-1 font-semibold ${
                    connectionMode === 'local' ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200'
                  }`}
                >
                  Local PC Server
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConnectionMode('agent');
                    setActiveFolderId(null);
                  }}
                  className={`rounded-lg px-2.5 py-1 font-semibold ${
                    connectionMode === 'agent' ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200'
                  }`}
                >
                  Online Host → Local Agent
                </button>
              </div>
            </div>
            <p className="mt-1.5 text-slate-600">
              An online cloud server cannot directly read <code className="rounded bg-white px-1">D:\</code> on your computer. When hosted online, run <code className="rounded bg-white px-1 font-mono">node agent/localFolderAgent.js</code> on your Windows PC (loopback <code className="rounded bg-white px-1">127.0.0.1:4545</code> with Bearer token auth) and enter its URL and token below:
            </p>
            {connectionMode === 'agent' && (
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="text"
                  value={agentUrl}
                  onChange={(e) => setAgentUrl(e.target.value)}
                  placeholder="http://127.0.0.1:4545"
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs"
                />
                <input
                  type="password"
                  value={agentToken}
                  onChange={(e) => setAgentToken(e.target.value)}
                  placeholder="Paste Local Agent Security Token"
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs"
                />
              </div>
            )}
          </div>
        )}

        {/* Path Input + Connect Button */}
        <form onSubmit={handleConnect} className="mt-4 flex flex-col gap-2.5 sm:flex-row">
          <input
            type="text"
            value={folderInput}
            onChange={(e) => setFolderInput(e.target.value)}
            placeholder="Enter Windows folder path, e.g. D:\Business Data"
            className="flex-1 rounded-xl border border-slate-300 px-3.5 py-2.5 font-mono text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
            required
          />
          <button
            type="submit"
            disabled={connecting}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            <FolderPlus className="h-4 w-4" />
            {connecting ? 'Connecting & Scanning...' : 'Connect Folder'}
          </button>
          {activeFolder && (
            <>
              <button
                type="button"
                onClick={handleRescan}
                disabled={rescanning}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${rescanning ? 'animate-spin' : ''}`} />
                {rescanning ? 'Rescanning...' : 'Refresh / Rescan'}
              </button>
              {connectionMode === 'local' && (
                <button
                  type="button"
                  onClick={() => runBillingSync(activeFolder.id)}
                  disabled={syncingBilling}
                  className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <ShieldCheck className="h-4 w-4" />
                  {syncingBilling ? 'Syncing...' : 'Sync Clients & JPG Jobs'}
                </button>
              )}
            </>
          )}
        </form>

        {connectionMode === 'local' && (
          <label className="mt-2.5 inline-flex items-center gap-2 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={autoSyncBilling}
              onChange={(e) => setAutoSyncBilling(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600"
            />
            <span>
              Auto-sync subfolders as Clients → Date/Month folders → JPG jobs (Height × Width × Qty + P Name)
            </span>
          </label>
        )}

        {/* Connected / Authorized Folders Pills */}
        {connectedFolders.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" /> Authorized Folders:
            </span>
            {connectedFolders.map((cf) => {
              const isActive = cf.id === activeFolderId;
              return (
                <div
                  key={cf.id}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition ${
                    isActive
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveFolderId(cf.id);
                      setSelectedFolderPath('');
                      setExpandedPaths(new Set());
                    }}
                    className="font-mono"
                  >
                    {cf.root_path} ({cf.total_files})
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDisconnect(cf.id)}
                    title="Disconnect folder"
                    className={`rounded-full p-0.5 ${
                      isActive ? 'hover:bg-indigo-500' : 'text-slate-400 hover:text-rose-600'
                    }`}
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {error && (
          <div className="mt-3 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
            <span>{error}</span>
          </div>
        )}

        {scanNotice && !error && (
          <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-medium text-emerald-800">
            {scanNotice}
          </div>
        )}

        {skippedErrors.length > 0 && (
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
            <div className="font-semibold">
              Skipped {skippedErrors.length} restricted subfolder(s) due to Windows permissions:
            </div>
            <ul className="mt-1 list-inside list-disc font-mono text-[11px] text-amber-800">
              {skippedErrors.slice(0, 5).map((e, i) => (
                <li key={i}>{e.path} ({e.code})</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Main Explorer Area */}
      {activeFolder && folderData && (
        <>
          {/* File-Type Filter Pills & Stats */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
            <div className="flex flex-wrap items-center gap-1.5">
              {FILE_CATEGORIES.map((cat) => {
                const count =
                  cat === 'ALL' ? activeFolder.total_files : countsByType[cat] || 0;
                const active = fileType === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setFileType(cat)}
                    className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                      active
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {cat === 'ALL' ? 'All Files' : cat} ({count})
                  </button>
                );
              })}
            </div>
            <div className="text-xs text-slate-500">
              Total: <strong className="text-slate-900">{activeFolder.total_folders}</strong> folder(s) ·{' '}
              <strong className="text-slate-900">{activeFolder.total_files}</strong> file(s) ·{' '}
              <strong className="text-slate-900">{formatBytes(activeFolder.total_size_bytes)}</strong>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Left: Original Folder Hierarchy Tree */}
            <div className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm lg:col-span-4 xl:col-span-3">
              <div className="mb-2 flex items-center justify-between border-b border-slate-100 px-2 pb-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Folder Hierarchy
                </span>
                {selectedFolderPath && (
                  <button
                    type="button"
                    onClick={() => setSelectedFolderPath('')}
                    className="text-[11px] font-semibold text-indigo-600 hover:underline"
                  >
                    Show All
                  </button>
                )}
              </div>
              <div className="max-h-[600px] overflow-y-auto">
                {rootNode ? (
                  <FolderTreeNode
                    node={rootNode}
                    childrenMap={childrenMap}
                    selectedFolderPath={selectedFolderPath}
                    expandedPaths={expandedPaths}
                    onToggleExpand={handleToggleExpand}
                    onSelectFolder={setSelectedFolderPath}
                  />
                ) : (
                  <div className="p-4 text-center text-xs text-slate-400">No folders found.</div>
                )}
              </div>
            </div>

            {/* Right: Search, Sort & Detailed File List */}
            <div className="rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-8 xl:col-span-9">
              <div className="flex flex-col justify-between gap-3 border-b border-slate-100 p-4 sm:flex-row sm:items-center">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search by file name, extension, parent folder, or path..."
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pr-3 pl-9 text-xs focus:border-indigo-500 focus:bg-white focus:outline-none"
                  />
                </div>

                <label className="flex shrink-0 items-center gap-2 text-xs text-slate-600">
                  <input
                    type="checkbox"
                    checked={includeSubfolders}
                    onChange={(e) => setIncludeSubfolders(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Include subfolders
                </label>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold text-slate-500">
                    <tr>
                      {[
                        { key: 'file_name', label: 'File Name' },
                        { key: 'file_extension', label: 'Ext' },
                        { key: 'file_type', label: 'Type' },
                        { key: 'file_size', label: 'Size', align: 'right' },
                        { key: 'parent_folder_name', label: 'Parent Folder' },
                        { key: 'created_date', label: 'Created Date' },
                        { key: 'last_modified_date', label: 'Last Modified' },
                      ].map((col) => (
                        <th
                          key={col.key}
                          onClick={() => handleSort(col.key)}
                          className={`cursor-pointer select-none px-3.5 py-3 hover:bg-slate-100 ${
                            col.align === 'right' ? 'text-right' : ''
                          }`}
                        >
                          <span className="inline-flex items-center gap-1">
                            {col.label}
                            <ArrowUpDown className={`h-3 w-3 ${sortBy === col.key ? 'text-indigo-600' : 'text-slate-300'}`} />
                          </span>
                        </th>
                      ))}
                      <th className="px-4 py-3">Full File Path</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {loadingData && folderData.files.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                          Loading scanned files...
                        </td>
                      </tr>
                    ) : folderData.files.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                          No files match your current folder or filter selection.
                        </td>
                      </tr>
                    ) : (
                      folderData.files.map((file) => (
                        <tr key={file.id} className="hover:bg-slate-50">
                          <td className="px-3.5 py-2.5">
                            <div className="flex items-center gap-2 font-medium text-slate-900">
                              {getFileIcon(file.file_type)}
                              <span className="max-w-[200px] truncate" title={file.file_name}>
                                {file.file_name}
                              </span>
                            </div>
                          </td>
                          <td className="px-3.5 py-2.5 font-mono text-[11px] text-slate-600">
                            {file.file_extension || '-'}
                          </td>
                          <td className="px-3.5 py-2.5">
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                              {file.file_type}
                            </span>
                          </td>
                          <td className="px-3.5 py-2.5 text-right font-mono tabular-nums text-slate-700">
                            {formatBytes(file.file_size)}
                          </td>
                          <td className="px-3.5 py-2.5 text-slate-700">{file.parent_folder_name}</td>
                          <td className="px-3.5 py-2.5 whitespace-nowrap tabular-nums text-slate-500">
                            {formatDate(file.created_date)}
                          </td>
                          <td className="px-3.5 py-2.5 whitespace-nowrap tabular-nums text-slate-500">
                            {formatDate(file.last_modified_date)}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500">
                            <div className="max-w-[280px] truncate" title={file.full_path}>
                              {file.full_path}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
