import React, { useState, useEffect } from 'react';
import { X, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { api, formatINR } from '../api';
import { ALL_MATERIAL_TYPES } from '../../../shared/materialCatalog';

export default function JobEditModal({ job, rates = [], onClose, onSaved }) {
  const [material, setMaterial] = useState(job.material || '');
  const [pName, setPName] = useState(job.p_name || '');
  const [functionName, setFunctionName] = useState(job.function_name || '');
  const [remarks, setRemarks] = useState(job.remarks || '');
  const [height, setHeight] = useState(job.height ?? '');
  const [width, setWidth] = useState(job.width ?? '');
  const [quantity, setQuantity] = useState(job.quantity || 1);
  const [pricingMethod, setPricingMethod] = useState(job.pricing_method || 'Per Square Foot');
  const [appliedRate, setAppliedRate] = useState(job.applied_rate || 0);
  const [totalAmount, setTotalAmount] = useState(job.total_amount || 0);
  const [manualTotalOverride, setManualTotalOverride] = useState(false);
  const [selectedRateId, setSelectedRateId] = useState(job.rate_master_id ? String(job.rate_master_id) : '');
  const [status, setStatus] = useState(
    job.status === 'Rate Verification Required' ? 'Verified' : job.status
  );
  const [saveToRateMaster, setSaveToRateMaster] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const activeRates = rates.filter((r) => r.is_active);

  function handleSelectRateMaster(rateIdStr) {
    setSelectedRateId(rateIdStr);
    const chosen = activeRates.find((r) => String(r.id) === rateIdStr);
    if (!chosen) return;
    setMaterial(chosen.material);
    if (chosen.material_type) {
      setPName(chosen.material_type);
    }
    setPricingMethod(chosen.pricing_method);
    setAppliedRate(chosen.rate);
    setManualTotalOverride(false);
  }

  useEffect(() => {
    if (manualTotalOverride) return;
    const w = Number(width) || 0;
    const h = Number(height) || 0;
    const q = Number(quantity) || 0;
    const r = Number(appliedRate) || 0;
    let calc = 0;
    if (q > 0 && r >= 0) {
      if (pricingMethod === 'Per Square Foot') {
        calc = w > 0 && h > 0 ? w * h * q * r : 0;
      } else {
        calc = q * r;
      }
    }
    setTotalAmount(Math.round((calc + Number.EPSILON) * 100) / 100);
  }, [width, height, quantity, pricingMethod, appliedRate, manualTotalOverride]);

  async function handleSubmit(e) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await api.updateJob(job.id, {
        material,
        p_name: pName,
        function_name: functionName,
        remarks,
        width: width === '' ? null : Number(width),
        height: height === '' ? null : Number(height),
        quantity: Number(quantity),
        pricing_method: pricingMethod,
        applied_rate: Number(appliedRate),
        total_amount: Number(totalAmount),
        status,
        save_to_rate_master: saveToRateMaster,
      });
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  const area = (Number(width) || 0) * (Number(height) || 0) * (Number(quantity) || 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h3 className="text-lg font-semibold text-slate-900">Verify & Edit Print Job</h3>
            <p className="mt-0.5 text-xs text-slate-500">
              {job.client_name} / {job.event_name} — <span className="font-mono">{job.primary_filename}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-6">
          {job.verification_reason && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <div>
                <div className="font-semibold">Verification Note</div>
                <div className="mt-0.5">{job.verification_reason}</div>
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          {activeRates.length > 0 && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Apply Rate from Rate Master
              </label>
              <select
                value={selectedRateId}
                onChange={(e) => handleSelectRateMaster(e.target.value)}
                className="w-full rounded-lg border border-indigo-200 bg-indigo-50/50 px-3 py-2 text-xs font-medium text-slate-800 focus:border-indigo-500 focus:outline-none"
              >
                <option value="">-- Choose Material & Type from Rate Master --</option>
                {activeRates.map((r) => (
                  <option key={r.id} value={String(r.id)}>
                    {r.material} {r.material_type ? `— ${r.material_type}` : '(All Types)'} : {formatINR(r.rate)} ({r.pricing_method})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">P Name (Material Type)</label>
              <input
                type="text"
                list="job-material-presets"
                value={pName}
                onChange={(e) => setPName(e.target.value)}
                placeholder="e.g. Black Back Flex"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Material</label>
              <input
                type="text"
                list="job-material-presets"
                value={material}
                onChange={(e) => setMaterial(e.target.value)}
                placeholder="e.g. Flex, Vinyl, Canvas"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
                required
              />
              <datalist id="job-material-presets">
                {ALL_MATERIAL_TYPES.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Function Name</label>
              <input
                type="text"
                value={functionName}
                onChange={(e) => setFunctionName(e.target.value)}
                placeholder="e.g. 20x20ft sangeet floor"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Remarks</label>
              <input
                type="text"
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="Add remarks or finishing note..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Height (ft)</label>
              <input
                type="number"
                step="any"
                min="0"
                value={height}
                onChange={(e) => setHeight(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Width (ft)</label>
              <input
                type="number"
                step="any"
                min="0"
                value={width}
                onChange={(e) => setWidth(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
              >
                <option value="Verified">Verified (Billable)</option>
                <option value="Auto-Billed">Auto-Billed</option>
                <option value="Rate Verification Required">Rate Verification Required</option>
                <option value="Voided">Voided (Do Not Bill)</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Quantity</label>
              <input
                type="number"
                step="any"
                min="0"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-indigo-500 focus:outline-none"
                required
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Pricing Method</label>
              <select
                value={pricingMethod}
                onChange={(e) => setPricingMethod(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
              >
                <option value="Per Sheet">Per Sheet</option>
                <option value="Per Piece">Per Piece</option>
                <option value="Per Square Foot">Per Square Foot</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Applied Rate (₹)</label>
              <input
                type="number"
                step="any"
                min="0"
                value={appliedRate}
                onChange={(e) => setAppliedRate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums focus:border-indigo-500 focus:outline-none"
                required
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-xs font-medium text-slate-700">Total Amount (₹)</label>
                <label className="flex items-center gap-1 text-[11px] text-slate-500">
                  <input
                    type="checkbox"
                    checked={manualTotalOverride}
                    onChange={(e) => setManualTotalOverride(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Custom
                </label>
              </div>
              <input
                type="number"
                step="any"
                min="0"
                value={totalAmount}
                onChange={(e) => {
                  setManualTotalOverride(true);
                  setTotalAmount(e.target.value);
                }}
                className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-semibold tabular-nums focus:border-indigo-500 focus:bg-white focus:outline-none"
                required
              />
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl bg-slate-50 px-3.5 py-2.5 text-xs text-slate-600">
            <span>Calculated Area: <strong className="text-slate-900">{area.toFixed(2)} sq.ft</strong></span>
            <span>Snapshot Total: <strong className="text-indigo-700">{formatINR(totalAmount)}</strong></span>
          </div>

          <label className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2.5 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={saveToRateMaster}
              onChange={(e) => setSaveToRateMaster(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600"
            />
            <span>Also save this Material + Size + Rate to Rate Master for future auto-billing</span>
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" />
              {saving ? 'Saving...' : 'Save & Apply Snapshot'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
