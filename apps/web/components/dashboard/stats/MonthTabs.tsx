"use client";
import { useMemo } from "react";
import { tunisWallTime } from "@tnajem/shared";
import { useLocale } from "@/components/LocaleProvider";
import { bilingual } from "@/lib/i18n";

/* « Ce mois · Le mois dernier · Depuis le début » — the period of the counters ("" = all). */
const copy = bilingual({
  fr: { label: "Période", now: "Ce mois", last: "Le mois dernier", all: "Depuis le début" },
  ar: { label: "المدّة", now: "الشهر هذا", last: "الشهر اللي فات", all: "من الأوّل" },
});
const pad = (n: number) => String(n).padStart(2, "0");

export function MonthTabs({ value, onChange }: { value: string; onChange: (m: string) => void }) {
  const { locale } = useLocale();
  const c = copy[locale];
  const [now, last] = useMemo(() => {
    const w = tunisWallTime(new Date());
    return [`${w.year}-${pad(w.month)}`, w.month === 1 ? `${w.year - 1}-12` : `${w.year}-${pad(w.month - 1)}`];
  }, []);
  return (
    <div role="group" aria-label={c.label} className="flex flex-wrap gap-2 mb-4" data-e2e="period">
      {([["", c.all], [now, c.now], [last, c.last]] as const).map(([v, label]) => (
        <button key={v} type="button" className={`btn btn-sm w-auto ${v === value ? "btn-outline" : "btn-ghost"}`} aria-pressed={v === value} onClick={() => onChange(v)}>{label}</button>
      ))}
    </div>
  );
}
