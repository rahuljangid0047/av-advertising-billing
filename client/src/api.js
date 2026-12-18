export function formatINR(value) {
  const num = Number(value) || 0;
  return `₹${num.toLocaleString('en-IN', {
    minimumFractionDigits: num % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatNumber(value) {
  const num = Number(value) || 0;
  return num.toLocaleString('en-IN', {
    maximumFractionDigits: 2,
  });
}

async function request(url, options = {}) {
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text || 'Invalid server response' };
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  getDashboard: () => request('/api/dashboard'),

  getRates: () => request('/api/rates'),
  createRate: (body) => request('/api/rates', { method: 'POST', body: JSON.stringify(body) }),
  updateRate: (id, body) => request(`/api/rates/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteRate: (id) => request(`/api/rates/${id}`, { method: 'DELETE' }),

  getClients: () => request('/api/clients'),
  createClient: (body) => request('/api/clients', { method: 'POST', body: JSON.stringify(body) }),
  updateClient: (id, body) => request(`/api/clients/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteClient: (id) => request(`/api/clients/${id}`, { method: 'DELETE' }),
  deleteClients: (ids) => request('/api/clients/bulk-delete', { method: 'POST', body: JSON.stringify({ ids }) }),
  getClientLedger: (id) => request(`/api/clients/${id}/ledger`),
  recordPayment: (clientId, body) =>
    request(`/api/clients/${clientId}/payments`, { method: 'POST', body: JSON.stringify(body) }),
  deletePayment: (paymentId) =>
    request(`/api/clients/payments/${paymentId}`, { method: 'DELETE' }),

  getJobs: (params = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') qs.set(k, v);
    });
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/jobs${suffix}`);
  },
  updateJob: (id, body) => request(`/api/jobs/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  recalculateJobsFromRates: (jobIds = null) =>
    request('/api/jobs/recalculate-rates', {
      method: 'POST',
      body: JSON.stringify({ jobIds }),
    }),
  simulateJob: (body) => request('/api/jobs/simulate', { method: 'POST', body: JSON.stringify(body) }),

  getInvoices: (params = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') qs.set(k, v);
    });
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/invoices${suffix}`);
  },
  getInvoice: (id) => request(`/api/invoices/${id}`),
  createInvoice: (body) => request('/api/invoices', { method: 'POST', body: JSON.stringify(body) }),
  updateInvoice: (id, body) => request(`/api/invoices/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteInvoice: (id) => request(`/api/invoices/${id}`, { method: 'DELETE' }),

  getMonitorStatus: () => request('/api/monitor/status'),
  updateSettings: (body) => request('/api/monitor/settings', { method: 'PUT', body: JSON.stringify(body) }),
  scanFolder: (body = {}) => request('/api/monitor/scan', { method: 'POST', body: JSON.stringify(body) }),
  browseFolder: (body = {}) => request('/api/monitor/browse-folder', { method: 'POST', body: JSON.stringify(body) }),
  syncBrowserFiles: (body) => request('/api/monitor/sync-browser-files', { method: 'POST', body: JSON.stringify(body) }),
  unsyncFolder: () => request('/api/monitor/unsync', { method: 'POST' }),
};

export function createLocalFolderClient({ mode = 'local', agentUrl = 'http://127.0.0.1:4545', agentToken = '' } = {}) {
  const base = mode === 'agent' ? agentUrl.replace(/\/+$/, '') : '';
  const headers = mode === 'agent' && agentToken ? { Authorization: `Bearer ${agentToken}` } : {};

  return {
    listFolders: () => request(`${base}/api/local-folders`, { headers }),
    connectFolder: (folder_path) =>
      request(`${base}/api/local-folders/connect`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ folder_path }),
      }),
    rescanFolder: (id, params = {}) => {
      const qs = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') qs.set(k, v);
      });
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request(`${base}/api/local-folders/${id}/rescan${suffix}`, {
        method: 'POST',
        headers,
      });
    },
    getFolderData: (id, params = {}) => {
      const qs = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== null && v !== '') qs.set(k, v);
      });
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request(`${base}/api/local-folders/${id}/data${suffix}`, { headers });
    },
    disconnectFolder: (id) =>
      request(`${base}/api/local-folders/${id}`, {
        method: 'DELETE',
        headers,
      }),
    syncBilling: (id, body = {}) =>
      request(`${base}/api/local-folders/${id}/sync-billing`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      }),
  };
}
