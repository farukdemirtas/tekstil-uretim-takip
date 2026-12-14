"use client";

import { useState } from "react";

type Tab = "today" | "prior";

const TONE = {
  teal: "border-teal-500 bg-teal-600 text-white",
  emerald: "border-emerald-500 bg-emerald-600 text-white",
  violet: "border-violet-500 bg-violet-600 text-white",
} as const;

const RING = {
  teal: "focus:ring-teal-500",
  emerald: "focus:ring-emerald-500",
  violet: "focus:ring-violet-500",
} as const;

export function EkAdetFields({
  stageLabel,
  slotSum,
  todayValue,
  priorValue,
  dailyTotal,
  onTodayChange,
  onPriorChange,
  tone = "teal",
}: {
  stageLabel: string;
  slotSum: number;
  todayValue: number;
  priorValue: number;
  dailyTotal: number;
  onTodayChange: (raw: string) => void;
  onPriorChange: (raw: string) => void;
  tone?: keyof typeof TONE;
}) {
  const [tab, setTab] = useState<Tab>("today");
  const fmt = (n: number) => n.toLocaleString("tr-TR");
  const idle =
    "border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800";
  const inputClass = `w-28 rounded-xl border border-slate-200/90 bg-white px-3 py-2 text-center text-xl font-bold tabular-nums text-slate-900 shadow-inner ring-1 ring-slate-200/80 focus:ring-2 dark:border-slate-600 dark:bg-slate-900 dark:text-white dark:ring-slate-600 ${RING[tone]}`;

  return (
    <div className="mt-4 border-t border-slate-200/80 pt-4 dark:border-slate-700/80">
      <div className="mb-3 flex flex-wrap gap-2" role="tablist" aria-label={`${stageLabel} ek adet`}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "today"}
          onClick={() => setTab("today")}
          className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${tab === "today" ? TONE[tone] : idle}`}
        >
          Bugün
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "prior"}
          onClick={() => setTab("prior")}
          className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${tab === "prior" ? TONE[tone] : idle}`}
        >
          Daha önce
        </button>
      </div>
      {tab === "today" ? (
        <>
          <p className="mb-3 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            Bugünkü ek adet saatlik toplama eklenir ve ekrandaki bugünkü sayıda görünür. Bu kutu boşsa ekranda ek adet görünmez.
          </p>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2">
              <input
                type="number"
                min={0}
                inputMode="numeric"
                className={inputClass}
                value={todayValue || ""}
                onChange={(e) => onTodayChange(e.target.value)}
                aria-label={`${stageLabel} bugünkü ek adet`}
              />
              <span className="text-sm text-slate-500 dark:text-slate-400">adet</span>
            </label>
            <p className="text-sm tabular-nums text-slate-600 dark:text-slate-300">
              Saatlik: {fmt(slotSum)} + bugün: {fmt(todayValue)} = <strong>{fmt(dailyTotal)}</strong>
            </p>
          </div>
        </>
      ) : (
        <>
          <p className="mb-3 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            Daha önceki günlere ait fark yalnızca oturum toplamına yazılır. Ekrandaki bugünkü sayıda görünmez.
          </p>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2">
              <input
                type="number"
                min={0}
                inputMode="numeric"
                className={inputClass}
                value={priorValue || ""}
                onChange={(e) => onPriorChange(e.target.value)}
                aria-label={`${stageLabel} önceki ek adet`}
              />
              <span className="text-sm text-slate-500 dark:text-slate-400">adet</span>
            </label>
            <p className="text-sm tabular-nums text-slate-600 dark:text-slate-300">
              Toplama eklenecek: <strong>{fmt(priorValue)}</strong>
            </p>
          </div>
        </>
      )}
    </div>
  );
}
