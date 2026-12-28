"use client";
import { useCallback, useEffect, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { AppPage, ErrorState, PageSkeleton } from "@/components/app/AppShell";
import { getMyCounters } from "@/app/actions-counters";
import { COMMISSION_PCT, type TutorCounters } from "@tnajem/shared";
import { bilingual } from "@/lib/i18n";
import { MonthTabs } from "./MonthTabs";

/* « Mes chiffres » — pending-list · 4. The tutor's own counters, from the rows
   (@tnajem/shared/counters says what each one counts), and the detail as a CSV file. */

const copy = bilingual({
  fr: {
    title: "Mes chiffres",
    csv: "Télécharger le détail (CSV)",
    taught: "Séances données", paid: "payantes", free: "gratuites",
    students: "Élèves", booked: "inscrits", present: "présents", paying: "payants par Tnajem",
    offer: "Mon offre Tnajem", used: "mois utilisés", left: "mois restants", noEnd: "sans fin",
    money: "Payé par carte sur Tnajem",
    collected: "Encaissé", commission: `Commission Tnajem (${COMMISSION_PCT} %)`, share: "Ta part", out: "Déjà versé", owed: "À te verser, depuis le début",
    moneyNote: "Seuls les paiements par carte passés par Tnajem comptent ici, remboursements déduits.",
    noStore: "Crée d'abord ta page de prof : tes chiffres s'afficheront ici.",
  },
  ar: {
    title: "أرقامي",
    csv: "نزّل التفاصيل (CSV)",
    taught: "حصص تعملو", paid: "بالخلاص", free: "بلاش",
    students: "التلامذة", booked: "مسجّلين", present: "حاضرين", paying: "خلّصو في Tnajem",
    offer: "العرض متاعي في Tnajem", used: "شهور تعدّاو", left: "شهور باقين", noEnd: "بلا نهاية",
    money: "تخلّص بالكارطة في Tnajem",
    collected: "دخل", commission: `عمولة Tnajem (\u2066${COMMISSION_PCT} %\u2069)`, share: "المناب متاعك", out: "وصلك", owed: "مازال لازم يوصلك، من الأوّل",
    moneyNote: "هوني كان الخلاص بالكارطة اللي عدّى من Tnajem، بعد ما ننحّيو الترجيع.",
    noStore: "اعمل صفحتك متاع أستاذ الأوّل : أرقامك يبانو هوني.",
  },
});

export const tnd = (n: number) => `${n.toFixed(2).replace(".", ",")} TND`;

export function StatsView() {
  const { locale } = useLocale();
  const c = copy[locale];
  const [month, setMonth] = useState("");
  const [data, setData] = useState<TutorCounters | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    setFailed(false);
    getMyCounters(month).then((r) => setData(r.counters ?? null)).catch(() => setFailed(true));
  }, [month]);
  useEffect(load, [load]);

  let body: React.ReactNode;
  if (failed) body = <ErrorState onRetry={load} />;
  else if (data === undefined) body = <PageSkeleton rows={4} />;
  else if (data === null) body = <p className="muted">{c.noStore}</p>;
  else {
    const group = (title: string, rows: [string, string | number, string?][], note?: string) => (
      <section className="u-card u-card-pad st-card">
        <h2>{title}</h2>
        <dl>{rows.map(([label, v, key]) => <div key={label}><dt>{label}</dt><dd className="hp-num" data-e2e={key}><bdi dir={typeof v === "number" || /\d/.test(v) ? "ltr" : undefined}>{v}</bdi></dd></div>)}</dl>
        {note && <p className="muted st-note">{note}</p>}
      </section>
    );
    body = (
      <div className="st-grid">
        {group(c.taught, [[c.paid, data.sessionsPaid, "st-paid"], [c.free, data.sessionsFree, "st-free"]])}
        {group(c.students, [[c.booked, data.booked, "st-booked"], [c.present, data.present, "st-present"], [c.paying, data.paying, "st-paying"]])}
        {group(c.offer, [[c.used, data.monthsUsed, "st-used"], [c.left, data.monthsLeft ?? c.noEnd, "st-left"]])}
        {group(c.money, [
          [c.collected, tnd(data.collectedTnd), "st-collected"], [c.commission, tnd(data.commissionTnd), "st-commission"], [c.share, tnd(data.shareTnd)],
          ...(data.paidOutTnd > 0 ? [[c.out, tnd(data.paidOutTnd)] as [string, string]] : []), [c.owed, tnd(data.owedTnd), "st-owed"],
        ], c.moneyNote)}
      </div>
    );
  }
  return (
    <AppPage title={c.title} actions={data ? <a href={`/api/tutor/counters-csv?month=${month}`} download className="btn btn-ghost btn-sm" data-e2e="stats-csv">{c.csv}</a> : undefined}>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <MonthTabs value={month} onChange={setMonth} />
      {body}
    </AppPage>
  );
}

const CSS = `
  .st-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr));gap:14px}
  .st-card{gap:10px;align-items:stretch}
  .st-card h2{font-size:16px;font-weight:700}
  .st-card dl{display:grid;gap:8px;margin:0}
  .st-card dl>div{display:flex;justify-content:space-between;align-items:baseline;gap:12px;border-block-end:1px solid var(--line);padding-block-end:8px}
  .st-card dt{font-size:14px;color:var(--ink2)}
  .st-card dd{margin:0;font-weight:700;font-size:17px;white-space:nowrap}
  .st-note{font-size:13px;line-height:1.55}
`;
