import React, { useState, useMemo } from 'react';
import { Plus, Pencil, Trash2, AlertTriangle, ShieldCheck, Check, X } from 'lucide-react';
import { api, formatINR } from '../api';
import { MATERIAL_CATALOG } from '../../../shared/materialCatalog';

export default function RateMasterTab({ rates, onRefresh }) {
  const [material, setMaterial] = useState('Flex');
  const [materialType, setMaterialType] = useState('Normal Flex');
  const [rate, setRate] = useState('25');
  const [notes, setNotes] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const availableTypes = useMemo(() => {
    const match = MATERIAL_CATALOG.find(
      (g) => g.category.toLowerCase() === material.trim().toLowerCase()
    );
    return match ? match.types : [];
  }, [material]);

  function handleSelectCategory(cat) {
    setMaterial(cat);
    const group = MATERIAL_CATALOG.find((g) => g.category === cat);
    if (group && group.types.length > 0) {
      setMaterialType(group.types[0]);
    } else {
      setMaterialType('');
    }
  }

  function startEdit(r) {
    setEditingId(r.id);
    setMaterial(r.material);
    setMaterialType(r.material_type || '');
    setRate(String(r.rate));
    setNotes(r.notes || '');
    setError('');
  }

  function resetForm() {
    setEditingId(null);
    setMaterial('Flex');
    setMaterialType('Normal Flex');
    setRate('25');
    setNotes('');
    setError('');
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const payload = {
        material: material.trim(),
        material_type: materialType.trim(),
        width: 1,
        height: 1,
        pricing_method: 'Per Square Foot',
        rate: Number(rate),
        notes: notes.trim(),
      };
      if (editingId) {
        await api.updateRate(editingId, payload);
      } else {
        await api.createRate(payload);
      }
      resetForm();
      onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(r) {
    setError('');
    try {
      await api.updateRate(r.id, { is_active: r.is_active ? 0 : 1 });
      await onRefresh();
    } catch (err) {
      setError(err.message || 'Failed to update rate status.');
    }
  }

  async function handleDelete(r) {
    const label = r.material_type ? `${r.material} (${r.material_type})` : r.material;
    if (!window.confirm(`Delete rate for "${label}"? Previous billed jobs will NOT be affected.`)) {
      return;
    }
    setError('');
    try {
      await api.deleteRate(r.id);
      if (editingId === r.id) resetForm();
      await onRefresh();
    } catch (err) {
      setError(err.message || 'Failed to delete rate.');
    }
  }

  const duplicateExists = rates.some((r) => r.has_duplicate_combo);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      {/* Add / Edit Material + Material Type Sq.Ft Rate Form */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-1">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {editingId ? 'Edit Rate Master Entry' : 'Add Rate (Material & Type)'}
            </h2>
            <p className="text-xs text-slate-500">Set per square foot rate for Material + Material Type</p>
          </div>
          {editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Material</label>
            <input
              type="text"
              list="material-categories"
              value={material}
              onChange={(e) => setMaterial(e.target.value)}
              placeholder="e.g. Flex, Vinyl, Canvas, MDF"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
              required
            />
            <datalist id="material-categories">
              {MATERIAL_CATALOG.map((g) => (
                <option key={g.category} value={g.category} />
              ))}
            </datalist>
            <div className="mt-1.5 flex flex-wrap gap-1">
              {MATERIAL_CATALOG.map((g) => (
                <button
                  key={g.category}
                  type="button"
                  onClick={() => handleSelectCategory(g.category)}
                  className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                    material.toLowerCase() === g.category.toLowerCase()
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {g.category}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              Material Type <span className="font-normal text-slate-400">(optional for All Types)</span>
            </label>
            <input
              type="text"
              list="material-type-options"
              value={materialType}
              onChange={(e) => setMaterialType(e.target.value)}
              placeholder="Leave blank for All Types, or e.g. Black Back Flex"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
            />
            <datalist id="material-type-options">
              {availableTypes.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
            {availableTypes.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => setMaterialType('')}
                  className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                    materialType === ''
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  All Types
                </button>
                {availableTypes.map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setMaterialType(t)}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                      materialType.toLowerCase() === t.toLowerCase()
                        ? 'bg-indigo-100 text-indigo-700 ring-1 ring-indigo-300'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Pricing Basis</label>
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700">
              Per Square Foot (Height × Width × Qty × Rate)
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Rate per Sq.Ft (₹)</label>
            <input
              type="number"
              step="any"
              min="0"
              value={rate}
              onChange={(e) => setRate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold tabular-nums focus:border-indigo-500 focus:outline-none"
              required
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Example: 10(H) × 5(W) × 2(Qty) = 100 sq.ft → {formatINR(100 * (Number(rate) || 0))}
            </p>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Notes (optional)</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Standard outdoor flex"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {editingId ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
            {saving ? 'Saving...' : editingId ? 'Update Sq.Ft Rate' : 'Add Sq.Ft Rate'}
          </button>
        </form>

        <div className="mt-4 flex items-start gap-2 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
          <span>
            Historical snapshot protection: changing rates here only updates past jobs if you click "Apply Rate Master" in Jobs & Verification.
          </span>
        </div>
      </div>

      {/* Rate Master Table */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm lg:col-span-2">
        <div className="border-b border-slate-100 px-5 py-4">
          <h2 className="text-base font-semibold text-slate-900">Rate Master ({rates.length})</h2>
          <p className="text-xs text-slate-500">
            Material & Material Type Per Square Foot pricing rules
          </p>

          {duplicateExists && (
            <div className="mt-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>
                Duplicate active rates detected for the same Material & Material Type. Jobs matching duplicate rates will automatically be flagged for <strong>Rate Verification Required</strong>.
              </span>
            </div>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-5 py-3">Material</th>
                <th className="px-4 py-3">Material Type</th>
                <th className="px-4 py-3">Pricing Method</th>
                <th className="px-4 py-3 text-right">Rate (₹ / Sq.Ft)</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rates.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-10 text-center text-xs text-slate-400">
                    No rates configured yet. Add your first Material & Type rate on the left.
                  </td>
                </tr>
              ) : (
                rates.map((r) => (
                  <tr key={r.id} className={!r.is_active ? 'bg-slate-50/70 opacity-60' : 'hover:bg-slate-50'}>
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-2 font-semibold text-slate-900">
                        {r.material}
                        {r.has_duplicate_combo && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                            Duplicate
                          </span>
                        )}
                      </div>
                      {r.notes && <div className="text-xs text-slate-400">{r.notes}</div>}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {r.material_type ? (
                        <span className="rounded-md bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700">
                          {r.material_type}
                        </span>
                      ) : (
                        <span className="text-slate-400">All Types</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">{r.pricing_method}</td>
                    <td className="px-4 py-3 text-right font-bold tabular-nums text-slate-900">
                      {formatINR(r.rate)} <span className="text-[11px] font-normal text-slate-500">/ sq.ft</span>
                    </td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => handleToggleActive(r)}
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          r.is_active
                            ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                            : 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                        }`}
                      >
                        {r.is_active ? 'Active' : 'Inactive'}
                      </button>
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => startEdit(r)}
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-indigo-50 hover:text-indigo-600"
                          title="Edit rate"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(r)}
                          className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                          title="Delete rate"
                        >
                          <Trash2 className="h-4 w-4" />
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
    </div>
  );
}
