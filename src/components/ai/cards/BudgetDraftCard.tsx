'use client';

import { useState } from 'react';
import { Check, Plus } from 'lucide-react';
import { apiClient, mapApiErrorMessage } from '@/lib/api-client';
import { formatIDR } from '@/lib/format';
import { getTransactionCategoryLabel } from '@/lib/categories';

interface BudgetDraftCardProps {
  category: string;
  limitAmount: number;
  month: number;
  year: number;
  durationMonths?: number;
  onSaved?: () => void;
}

export default function BudgetDraftCard({ category, limitAmount, month, year, durationMonths = 1, onSaved }: BudgetDraftCardProps) {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formatter = new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric' });
  const startPeriod = formatter.format(new Date(year, month - 1, 1));
  const endPeriod = formatter.format(new Date(year, month - 2 + durationMonths, 1));
  const period = durationMonths > 1 ? `${startPeriod} – ${endPeriod}` : startPeriod;

  const handleSave = async () => {
    if (saving || saved) return;
    setSaving(true);
    setError(null);
    try {
      await apiClient.post(durationMonths > 1 ? '/api/budgets/range' : '/api/budgets', {
        category, limitAmount, month, year,
        ...(durationMonths > 1 ? { durationMonths } : {}),
      });
      setSaved(true);
      onSaved?.();
    } catch (cause) {
      setError(mapApiErrorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="w-full max-w-md rounded-[20px] border border-[#E8EAF2] bg-white px-5 py-5 sm:px-6 sm:py-6">
      <div className="flex items-baseline justify-between gap-4">
        <h4 className="text-sm font-medium text-[#757A95]">Anggaran {getTransactionCategoryLabel(category)}</h4>
        <span className="shrink-0 text-xs font-semibold text-[#5F5ED4]">{saved ? 'Tersimpan' : 'Siap disimpan'}</span>
      </div>
      <div className="mt-3">
        <span className="block text-xs text-[#757A95]">Batas bulanan</span>
        <span className="block text-[25px] font-bold tracking-tight tabular-nums text-[#242636]">{formatIDR(limitAmount)}</span>
      </div>
      <div className="mt-5 flex items-baseline justify-between gap-4 border-t border-[#E8EAF2] pt-4 text-sm">
        <span className="text-[#757A95]">Periode{durationMonths > 1 ? ` · ${durationMonths} bulan` : ''}</span>
        <span className="text-right font-semibold text-[#242636]">{period}</span>
      </div>
      {error && <p role="alert" className="mt-3 text-xs text-[#D94F4F]">{error}</p>}
      <button
        type="button"
        onClick={handleSave}
        disabled={saving || saved}
        className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#7C7CE6] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#6968CF] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7C7CE6] disabled:cursor-default disabled:opacity-60"
      >
        {saved ? <Check size={16} /> : <Plus size={16} />}
        {saved ? 'Anggaran tersimpan' : saving ? 'Menyimpan...' : 'Simpan anggaran'}
      </button>
    </div>
  );
}
