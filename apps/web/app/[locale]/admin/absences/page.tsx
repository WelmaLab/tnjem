"use client";
import { useEffect, useState } from "react";
import { Link } from "@/components/Link";
import { AdminTabs } from "@/components/admin/AdminTabs";
import { ConfirmDialog } from "@/components/app/ConfirmDialog";
import { Spinner } from "@/components/ui";
import { useLocale } from "@/components/LocaleProvider";
import { useToast } from "@/components/useToast";
import { SiteShell } from "@/components/SiteShell";
import { Shield } from "@/components/icons";
import { UserText } from "@/components/UserText";
import { decideAbsence, listAbsences, type AdminAbsence } from "@/app/actions-no-show";
import { formatInTunis } from "@tnajem/shared";
import { bilingual } from "@/lib/i18n";

/* /admin/absences — pending-list · 2. « Le prof n'est pas venu », reported by students.
   Confirming cancels the class for everyone and flags every paid seat for a full refund
   (they then show on /admin/refunds); refusing tells the students who reported. */

const copy = bilingual({
  fr: {
    eyebrow: "ADMIN",
    title: "Absences de profs",
    lead: "Des élèves signalent que le prof n'est pas venu. Vérifie auprès du prof avant de décider : une absence confirmée annule la séance pour tous, et les places payées passent dans « Remboursements ».",
    deniedTitle: "Accès réservé",
    deniedNote: "Cette page est réservée aux administrateurs.",
    signIn: "Se connecter",
    empty: "Aucune absence à vérifier.",
    tutor: "Prof", reports: "Signalé par", students: (n: number, of: number) => `${n} élève${n > 1 ? "s" : ""} sur ${of}`,
    since: "Signalé le",
    tutorIn: "Entrée du prof", never: "aucune entrée enregistrée", studentsIn: "Élèves entrés",
    confirm: "Absence confirmée", reject: "La séance a eu lieu",
    askConfirm: "Confirmer l'absence du prof ?", askConfirmBody: "La séance est annulée pour tous les élèves, personne ne doit rien, et chaque place payée est à rembourser en totalité. C'est définitif.",
    askReject: "La séance a bien eu lieu ?", askRejectBody: "Les élèves qui ont signalé l'absence sont prévenus. Rien ne change pour leurs places.",
    back: "Retour", saved: "Décision enregistrée.", already: "Déjà traité.", error: "Une erreur s'est produite. Réessaie.",
  },
  ar: {
    eyebrow: "أدمين",
    title: "غيابات الأساتذة",
    lead: "تلامذة يقولو اللي الأستاذ ما جاش. تثبّت مع الأستاذ قبل ما تقرّر : غياب متأكّد يلغي الحصة للناس الكل، والبلايص المخلّصة تمشي لـ« الترجيع ».",
    deniedTitle: "الدخول محجوز",
    deniedNote: "الصفحة هاذي محجوزة للأدمين برك.",
    signIn: "ادخل",
    empty: "ما فمّا حتى غياب لازم تتثبّت منّو.",
    tutor: "الأستاذ", reports: "بلّغو", students: (n: number, of: number) => `${n} تلميذ من ${of}`,
    since: "تبلّغ نهار",
    tutorIn: "دخول الأستاذ", never: "ما تسجّل حتى دخول", studentsIn: "تلامذة دخلو",
    confirm: "الغياب متأكّد", reject: "الحصة صارت",
    askConfirm: "تأكّد غياب الأستاذ ؟", askConfirmBody: "الحصة تتلغى للتلامذة الكل، حتى حد ما عليه والو، وكل بلاصة مخلّصة لازم تترجّع كاملة. القرار نهائي.",
    askReject: "الحصة صارت بالحق ؟", askRejectBody: "التلامذة اللي بلّغو يوصلهم الجواب. ما يتبدّل شي في بلايصهم.",
    back: "ارجع", saved: "القرار تسجّل.", already: "تعالج من قبل.", error: "صار مشكل. عاود.",
  },
});

export default function AdminAbsencesPage() {
  const { locale } = useLocale();
  const c = copy[locale];
  const { toast, showToast } = useToast();
  const [rows, setRows] = useState<AdminAbsence[] | null | undefined>(undefined); // null = not an admin
  const [ask, setAsk] = useState<{ classId: string; decision: "confirm" | "reject" } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    listAbsences().then((r) => alive && setRows(r.ok ? r.absences ?? [] : null)).catch(() => alive && setRows(null));
    return () => { alive = false; };
  }, []);

  async function decide() {
    if (!ask || busy) return;
    setBusy(true);
    const r = await decideAbsence(ask.classId, ask.decision).catch(() => null);
    setBusy(false);
    if (r?.ok || r?.error === "already-done") setRows((cur) => cur?.filter((x) => x.classId !== ask.classId));
    showToast(r?.ok ? c.saved : r?.error === "already-done" ? c.already : c.error);
    setAsk(null);
  }

  const when = (iso: string) => formatInTunis(iso, locale, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

  return (
    <SiteShell>
      <section className="web-section tight">
        <div className="container container-narrow">
          <div className="mb-6">
            <span className="web-eyebrow inline-flex items-center gap-1.5 mb-2"><Shield className="w-4 h-4" />{c.eyebrow}</span>
            <h1 className="web-h2">{c.title}</h1>
            {rows && (<><p className="muted mt-2 leading-[1.6]">{c.lead}</p><AdminTabs current="absences" /></>)}
          </div>
          {rows === undefined && <div className="panel panel-pad grid place-items-center"><Spinner /></div>}
          {rows === null && (
            <div className="panel panel-pad grid place-items-center gap-3 text-center">
              <h2 className="font-display text-[22px]">{c.deniedTitle}</h2>
              <p className="muted leading-[1.6]">{c.deniedNote}</p>
              <Link href="/auth" className="btn btn-primary btn-sm">{c.signIn}</Link>
            </div>
          )}
          {rows?.length === 0 && <p role="status" className="panel panel-pad muted">{c.empty}</p>}
          <ul className="flex flex-col gap-4" data-e2e="absences-list">
            {rows?.map((r) => (
              <li key={r.classId} className="panel panel-pad flex flex-col gap-3" data-e2e="absence-row" data-class-id={r.classId}>
                <div className="font-display text-[18px]"><UserText>{r.classTitle}</UserText> · {when(r.classAt)}</div>
                <dl className="grid gap-1.5 text-[14px]">
                  <div className="flex gap-2 flex-wrap"><dt className="font-bold">{c.tutor}</dt><dd><UserText>{r.tutorName ?? "—"}</UserText></dd></div>
                  <div className="flex gap-2 flex-wrap"><dt className="font-bold">{c.reports}</dt><dd>{c.students(r.reports, r.seats)}</dd></div>
                  <div className="flex gap-2 flex-wrap"><dt className="font-bold">{c.since}</dt><dd>{when(r.firstAt)}</dd></div>
                  <div className="flex gap-2 flex-wrap" data-e2e="absence-tutor-in"><dt className="font-bold">{c.tutorIn}</dt><dd>{r.tutorJoinedAt ? when(r.tutorJoinedAt) : c.never}</dd></div>
                  <div className="flex gap-2 flex-wrap"><dt className="font-bold">{c.studentsIn}</dt><dd>{r.studentsJoined}</dd></div>
                </dl>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className="btn btn-outline btn-sm w-auto" onClick={() => setAsk({ classId: r.classId, decision: "confirm" })} data-e2e="absence-confirm">{c.confirm}</button>
                  <button type="button" className="btn btn-ghost btn-sm w-auto" onClick={() => setAsk({ classId: r.classId, decision: "reject" })} data-e2e="absence-reject">{c.reject}</button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>
      <ConfirmDialog
        open={ask !== null}
        title={ask?.decision === "reject" ? c.askReject : c.askConfirm}
        confirmLabel={ask?.decision === "reject" ? c.reject : c.confirm}
        cancelLabel={c.back}
        onConfirm={decide}
        onClose={() => setAsk(null)}
        busy={busy}
        tone={ask?.decision === "reject" ? "primary" : undefined}
      >
        <p>{ask?.decision === "reject" ? c.askRejectBody : c.askConfirmBody}</p>
      </ConfirmDialog>
      {toast}
    </SiteShell>
  );
}
