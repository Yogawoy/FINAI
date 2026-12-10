'use client';

import React from 'react';
import { Plus, ArrowRight } from 'lucide-react';

interface ClarificationCardProps {
  message: string;
  relatedGoalId?: string;
  newGoalHref?: string;
  newGoalLabel?: string;
  existingGoalName?: string;
  confirmAction?: () => void;
  draft?: { title: string; details: { label: string; value: string }[]; missing: string };
  walletOptions?: { id: string; name: string; type?: string }[];
  onSelectWallet?: (walletName: string) => void;
}

export default function ClarificationCard({
  message,
  relatedGoalId,
  newGoalHref,
  newGoalLabel,
  existingGoalName,
  confirmAction,
  draft,
  walletOptions,
  onSelectWallet,
}: ClarificationCardProps) {
  const visibleDetails = draft?.details.filter((detail) => !draft.title.endsWith(detail.value)) ?? [];
  const examples: Record<string, string> = {
    Kategori: 'Contoh: makanan, transportasi, belanja',
    'Batas anggaran': 'Contoh: Rp 500.000',
    Batas: 'Contoh: Rp 500.000',
    Periode: 'Contoh: bulan ini, Januari 2027, atau 5 bulan',
    'Nama target': 'Contoh: laptop atau liburan',
    'Nominal target': 'Contoh: Rp 10 juta',
    Durasi: 'Contoh: 6 bulan',
  };
  const completedCount = draft ? visibleDetails.length + (draft.title.endsWith('baru') ? 0 : 1) : 0;

  return (
    <div className="w-full max-w-md rounded-[20px] border border-[#E8EAF2] bg-white px-5 py-5 sm:px-6 sm:py-6">
      {draft ? (
        <div>
          <div className="flex items-baseline justify-between gap-4">
            <p className="text-sm font-medium text-[#757A95]">{draft.title}</p>
            <span className="shrink-0 text-xs tabular-nums text-[#757A95]">{completedCount}/3 terisi</span>
          </div>
          <div className="mt-3 flex items-baseline justify-between gap-4">
            <h4 className="text-[19px] font-bold leading-tight text-[#242636]">{draft.missing}</h4>
            <span className="shrink-0 text-xs font-semibold text-[#5F5ED4]">Belum diisi</span>
          </div>
          {examples[draft.missing] && <p className="mt-1 text-xs text-[#757A95]">{examples[draft.missing]}</p>}
          {visibleDetails.length > 0 && (
            <div className="mt-5 space-y-2 border-t border-[#E8EAF2] pt-4 text-sm">
              {visibleDetails.map((detail) => (
                <div key={detail.label} className="flex items-baseline justify-between gap-4">
                  <span className="text-[#757A95]">{detail.label}</span>
                  <span className="text-right font-semibold tabular-nums text-[#242636]">{detail.value}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <p className="text-sm leading-relaxed text-[#242636] whitespace-pre-line">{message}</p>
      )}

      {walletOptions && walletOptions.length > 0 && onSelectWallet && (
        <div className="mt-4 flex flex-wrap gap-2">
          {walletOptions.map((wallet) => (
            <button
              key={wallet.id}
              type="button"
              onClick={() => onSelectWallet(wallet.name)}
              className="rounded-xl border border-[#D9D6F7] bg-[#F5F4FF] px-3 py-2 text-sm font-semibold text-[#5F5ED4] transition-colors hover:bg-[#E4E2FB]"
            >
              {wallet.name}
            </button>
          ))}
        </div>
      )}

      {relatedGoalId ? (
        <div className="mt-4 space-y-2">
          <div className="text-[11px] text-[#757A95]">
            {existingGoalName ? (
              <span className="font-semibold">{existingGoalName}</span>
            ) : null}
          </div>

          <div className="flex flex-wrap gap-2">
            {newGoalHref ? (
              <a
                href={newGoalHref}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl bg-[#E4E2FB] text-[#7C7CE6] hover:bg-[#D9D6F7] transition-colors"
              >
                <Plus size={14} />
                {newGoalLabel || 'Buat target baru'}
              </a>
            ) : null}
            {confirmAction ? (
              <button
                type="button"
                onClick={confirmAction}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-xl bg-gradient-to-r from-[#7C7CE6] to-[#8C8BE8] text-white shadow-sm hover:brightness-110 transition-colors"
              >
                Tambah ke target ini
                <ArrowRight size={14} />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

    </div>
  );
}
