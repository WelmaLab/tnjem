"use client";
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "@/components/Link";
import { AdminTabs } from "@/components/admin/AdminTabs";
import { MonthTabs } from "@/components/dashboard/stats/MonthTabs";
import { tnd } from "@/components/dashboard/stats/StatsView";
import { Spinner } from "@/components/ui";
import { useLocale } from "@/components/LocaleProvider";
import { SiteShell } from "@/components/SiteShell";
import { Shield } from "@/components/icons";
import { UserText } from "@/components/UserText";
import { getAdminCounters, type AdminCounterRow } from "@/app/actions-counters";
import { COMMISSION_PCT } from "@tnajem/shared";
import { bilingual } from "@/lib/i18n";

/* /admin/counters — pending-list · 4: every tutor's counters, and the same as a CSV file. */

const copy = bilingual({
  fr: {
    eyebrow: "ADMIN", title: "Compteurs des profs",
    lead: "Séances données, élèves, mois d'offre et paiements par carte, prof par prof. Les montants sont nets des remboursements.",
    deniedTitle: "Accès réservé", deniedNote: "Cette page est réservée aux administrateurs.", signIn: "Se connecter",
    search: "Nom ou page du prof", go: "Chercher", csv: "Télécharger en CSV", empty: "Aucun prof trouvé.",
    capped: (n: number) => `Seuls les ${n} premiers profs sont affichés. Le CSV les contient tous.`, test: "Compte de test",
    sessions: "Séances payantes / gratuites", students: "Élèves inscrits / présents / payants", months: "Mois utilisés / restants", noEnd: "sans fin",
    collected: "Encaissé", commission: `Commission ${COMMISSION_PCT} %`, share: "Part du prof", out: "Déjà versé", owed: "À verser, depuis le début",
    error: "Une erreur s'est produite. Réessaie.",
  },
  ar: {
    eyebrow: "أدمين", title: "أرقام الأساتذة",
    lead: "الحصص، التلامذة، شهور العرض والخلاص بالكارطة، أستاذ بأستاذ. المبالغ بعد ما ننحّيو الترجيع.",
    deniedTitle: "الدخول محجوز", deniedNote: "الصفحة هاذي محجوزة للأدمين برك.", signIn: "ادخل",
    search: "اسم الأستاذ ولا صفحتو", go: "لوّج", csv: "نزّل CSV", empty: "ما لقينا حتى أستاذ.",
    capped: (n: number) => `ظاهرين كان أوّل ${n} أستاذ. ملف الـCSV فيه الكل.`, test: "حساب تجربة",
    sessions: "حصص بالخلاص / بلاش", students: "تلامذة مسجّلين / حاضرين / خلّصو", months: "شهور تعدّاو / باقين", noEnd: "بلا نهاية",
    collected: "دخل", commission: `العمولة \u2066${COMMISSION_PCT} %\u2069`, share: "مناب الأستاذ", out: "وصلو", owed: "لازم يوصلو، من الأوّل",
    error: "صار مشكل. عاود.",
  },
});

export default function AdminCountersPage() {
  const { locale } = useLocale();
  const c = copy[locale];
  const [month, setMonth] = useState("");
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<AdminCounterRow[] | null | undefined>(undefined); // null = not an admin
  const [capped, setCapped] = useState<number | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    setError(false);
    getAdminCounters(month, q)
      .then((r) => { if (alive) { setRows(r.ok ? r.tutors ?? [] : null); setCapped(r.capped && r.limit ? r.limit : null); } })
      .catch(() => { if (alive) { setError(true); setRows((cur) => cur ?? []); } });
    return () => { alive = false; };
  }, [month, q]);

  const line = (label: string, value: string) => <div className="flex justify-between gap-3 flex-wrap"><dt className="muted">{label}</dt><dd className="font-bold hp-num"><bdi dir="ltr">{value}</bdi></dd></div>;
  return (
    <SiteShell>
      <section className="web-section tight">
        <div className="container container-narrow">
          <div className="mb-6">
            <span className="web-eyebrow inline-flex items-center gap-1.5 mb-2"><Shield className="w-4 h-4" />{c.eyebrow}</span>
            <h1 className="web-h2">{c.title}</h1>
            {rows && (<><p className="muted mt-2 leading-[1.6]">{c.lead}</p><AdminTabs current="counters" /></>)}
          </div>
          {rows === undefined && <div className="panel panel-pad grid place-items-center"><Spinner /></div>}
          {rows === null && (
            <div className="panel panel-pad grid place-items-center gap-3 text-center">
              <h2 className="font-display text-[22px]">{c.deniedTitle}</h2>
              <p className="muted leading-[1.6]">{c.deniedNote}</p>
              <Link href="/auth" className="btn btn-primary btn-sm">{c.signIn}</Link>
            </div>
          )}
          {rows && (
            <>
              <form className="flex flex-wrap gap-2 items-end mb-4" onSubmit={(e: FormEvent) => { e.preventDefault(); setQ(typed.trim()); }}>
                <label className="flex-[1_1_220px] min-w-0">
                  <span className="field-label block mb-1.5">{c.search}</span>
                  <span className="inp block"><input value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={80} data-e2e="counters-q" /></span>
                </label>
                <button type="submit" className="btn btn-outline btn-sm w-auto">{c.go}</button>
                <a href={`/api/admin/counters-csv?${new URLSearchParams({ month, q })}`} download className="btn btn-ghost btn-sm w-auto" data-e2e="counters-csv">{c.csv}</a>
              </form>
              <MonthTabs value={month} onChange={setMonth} />
              {error && <p role="alert" className="panel panel-pad">{c.error}</p>}
              {capped !== null && <p className="muted text-[14px] mb-3">{c.capped(capped)}</p>}
              {rows.length === 0 && !error && <p role="status" className="panel panel-pad muted">{c.empty}</p>}
              <ul className="flex flex-col gap-4" data-e2e="counters-list">
                {rows.map((r) => (
                  <li key={r.tutorId} className="panel panel-pad flex flex-col gap-3" data-e2e="counters-row" data-slug={r.slug}>
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`/${r.slug}`} className="font-display text-[18px]"><UserText>{r.name}</UserText></Link>
                      {r.isTest && <span className="chip chip-sand">{c.test}</span>}
                    </div>
                    <dl className="grid gap-1.5 text-[14px]">
                      {line(c.sessions, `${r.sessionsPaid} / ${r.sessionsFree}`)}
                      {line(c.students, `${r.booked} / ${r.present} / ${r.paying}`)}
                      {line(c.months, `${r.monthsUsed} / ${r.monthsLeft ?? c.noEnd}`)}
                      {line(c.collected, tnd(r.collectedTnd))}
                      {line(c.commission, tnd(r.commissionTnd))}
                      {line(c.share, tnd(r.shareTnd))}
                      {r.paidOutTnd > 0 && line(c.out, tnd(r.paidOutTnd))}
                      {line(c.owed, tnd(r.owedTnd))}
                    </dl>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </section>
    </SiteShell>
  );
}
