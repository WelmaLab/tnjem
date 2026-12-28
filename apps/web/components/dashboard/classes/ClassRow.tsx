"use client";
import { useEffect, useState } from "react";
import { Link } from "@/components/Link";
import { useLocale } from "@/components/LocaleProvider";
import { UserText } from "@/components/UserText";
import { Copy as CopyIcon } from "@/components/icons";
import { ConfirmDialog } from "@/components/app/ConfirmDialog";
import { DateTimeField } from "@/components/app/DatePicker";
import { ShareButton } from "@/components/share/ShareButton"; // espace prof v2 · growth (P3, C3)
import { StartSessionLink } from "./StartSessionLink"; // live-fixes-3 · A1
import { cancelClass, rescheduleClass, setClassUnlisted } from "@/app/actions"; // december-sprint · E (D18): + setClassUnlisted
import { monthLabel, toWallInput, type DashboardClass } from "@tnajem/shared";
import { bilingual } from "@/lib/i18n";
import "./ClassRow.css"; // december-sprint · E (D18): the toggle's 44px tap target

/* espace prof v2 · shell — one row of « Mes classes », with its actions:

     Démarrer         → the live lobby /live/<id> (live-fixes-3 · A1, StartSessionLink)
     Dupliquer       → the new-class form, prefilled from this class (?from=<id>)
     Modifier la date → move it (POST /classes/:id/reschedule): nobody is dropped,
                        everyone is told, and those who booked may cancel free
     Annuler          → POST /classes/:id/cancel, behind a confirmation dialog:
                        every seat is released and nothing is retained
     Partager         → the share sheet for the class page (growth, contract C3)
     Non listé        → december-sprint · E (D18): the tag, and the switch between
                        « link / QR only » and « on my page » (POST /classes/:id/unlisted)

   The two confirmations say different things because the consequences differ —
   cancelling ends the class for everyone and cannot be undone, moving keeps every
   seat. Both say what happens to the STUDENTS, the part a tutor cannot see from
   here. The rules themselves are the API's (Step 11); this only asks. */

const copy = bilingual({
  fr: {
    duplicate: "Dupliquer",
    attendance: "Présence", // pending-list · 3
    edit: "Modifier la date",
    cancel: "Annuler",
    keep: "Garder la séance",
    back: "Retour",
    confirmCancel: "Annuler cette séance ?",
    cancelBody:
      "Toutes les places réservées sont libérées et chaque élève est prévenu. Rien n'est retenu : c'est toi qui annules, ils ne doivent rien. C'est définitif.",
    confirmCancelCta: "Oui, annuler",
    cancelling: "Annulation…",
    confirmMove: "Nouvelle date et heure",
    moveBody:
      "Personne n'est désinscrit : les élèves sont prévenus du nouvel horaire. Ceux qui avaient déjà réservé pourront annuler sans frais, même à moins de 48h — ils n'avaient pas choisi ce créneau.",
    confirmMoveCta: "Déplacer la séance",
    moving: "Déplacement…",
    okCancelled: (n: number) => (n === 1 ? "Séance annulée. 1 élève prévenu." : `Séance annulée. ${n} élèves prévenus.`),
    okMoved: (n: number) => (n === 1 ? "Séance déplacée. 1 élève prévenu." : `Séance déplacée. ${n} élèves prévenus.`),
    errStarted: "Cette séance a déjà commencé.",
    errDate: "Choisis une date à venir.",
    errGeneric: "Ça n'a pas marché. Réessaie.",
    seats: (taken: number, total: number) => `${taken}/${total} inscrits`,
    phaseUpcoming: "À venir",
    phaseLive: "En direct",
    phaseDone: "Terminée",
    phaseCancelled: "Annulée",
    actions: (t: string) => `Actions pour « ${t} »`,
    // december-sprint · E (D18)
    unlistedTag: "Non listé",
    unlist: "Rendre non listé",
    relist: "Afficher sur ma page",
    okUnlisted: "Classe non listée : seuls ceux qui ont le lien ou le QR code la voient.",
    okRelisted: "Classe affichée sur ta page et dans Explorer.",
  },
  ar: {
    duplicate: "انسخ",
    attendance: "الحضور",
    edit: "بدّل الوقت",
    cancel: "ألغي",
    keep: "خلّي الحصة",
    back: "ارجع",
    confirmCancel: "تلغي الحصة هاذي ؟",
    cancelBody:
      "البلايص المحجوزة الكل تتسرّح وكل تلميذ يتعلم. ما يتحبس والو: إنت اللي لغيت، وما عليهم والو. القرار نهائي.",
    confirmCancelCta: "إي، ألغي",
    cancelling: "قاعد يلغي…",
    confirmMove: "التاريخ والوقت الجداد",
    moveBody:
      "حتّى حد ما يتشطب: التلامذة يتعلمو بالوقت الجديد. واللي كانو حاجزين ينجّمو يلغيو بلا مصاريف، حتى كان أقلّ من 48 ساعة — ما اختاروش الوقت هذا.",
    confirmMoveCta: "بدّل الوقت",
    moving: "قاعد يبدّل…",
    okCancelled: (n: number) => `الحصة تلغات. ${n} تلميذ تعلمو.`,
    okMoved: (n: number) => `الحصة تبدّلت. ${n} تلميذ تعلمو.`,
    errStarted: "الحصة هاذي بدات قبل.",
    errDate: "اختار تاريخ جاي.",
    errGeneric: "ما مشاتش. عاود حاول.",
    seats: (taken: number, total: number) => `${taken}/${total} محجوز`,
    phaseUpcoming: "جاية",
    phaseLive: "دايركت",
    phaseDone: "وفات",
    phaseCancelled: "تلغات",
    actions: (t: string) => `أعمال « ${t} »`,
    unlistedTag: "بالرابط برك",
    unlist: "خلّيها بالرابط برك",
    relist: "ورّيها في صفحتي",
    okUnlisted: "الحصة ولات بالرابط برك : كان اللي عندو الرابط ولا الـ ⁦QR code⁩ يشوفها.",
    okRelisted: "الحصة ولات تبان في صفحتك وفي « اكتشف ».",
  },
});

type Copy = (typeof copy)["fr"] | (typeof copy)["ar"];

function PhaseTag({ k, c }: { k: DashboardClass; c: Copy }) {
  const phase = k.status === "cancelled" ? "cancelled" : (k.phase ?? "upcoming");
  // Phase A+ (U3): "En direct" is the paper pill with a rose dot — never green.
  const [label, cls] =
    phase === "live" ? [c.phaseLive, "tag tag-live"]
      : phase === "done" ? [c.phaseDone, "chip chip-sand"]
      : phase === "cancelled" ? [c.phaseCancelled, "chip chip-rose"]
      : [c.phaseUpcoming, "chip chip-soft"];
  return <span className={cls} data-e2e="class-phase" data-phase={phase}>{label}</span>;
}

export function ClassRow({ k, onChanged, notify, autoEdit = false }: {
  k: DashboardClass; onChanged: () => void; notify: (msg: string) => void;
  /** live-fixes-3 · A3: « Modifier » on the owner's class page lands here, this row's date dialog open. */
  autoEdit?: boolean;
}) {
  const { t, locale } = useLocale();
  const c = copy[locale];
  const [dialog, setDialog] = useState<"none" | "cancel" | "move">("none");
  const [busy, setBusy] = useState(false);
  const [when, setWhen] = useState("");
  const [err, setErr] = useState<string | null>(null);

  const actionable = k.status === "scheduled" && k.phase === "upcoming";
  const shareable = k.status !== "cancelled" && (k.phase === "upcoming" || k.phase === "live");

  // live-fixes-3 · A3: opened once, from the class page's « Modifier » (?edit=<id>).
  useEffect(() => {
    if (!autoEdit || !actionable) return;
    setWhen(toWallInput(k.starts_at));
    setErr(null);
    setDialog("move");
  }, [autoEdit, actionable, k.starts_at]);

  function messageFor(code: string | undefined): string {
    if (code === "already-started") return c.errStarted;
    if (code === "invalid-date" || code === "date-in-past") return c.errDate;
    return c.errGeneric;
  }

  async function doCancel() {
    if (busy) return;
    setBusy(true);
    const res = await cancelClass({ classId: k.id }).catch(() => null);
    setBusy(false);
    setDialog("none");
    if (!res?.ok) {
      notify(messageFor(res?.error));
      return;
    }
    notify(c.okCancelled(res.cancelled ?? 0));
    onChanged();
  }

  // december-sprint · E (D18): flip « link / QR only ». Nobody who booked is touched.
  async function doUnlisted() {
    if (busy) return;
    setBusy(true);
    const next = !k.unlisted;
    const res = await setClassUnlisted({ classId: k.id, unlisted: next }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      notify(c.errGeneric);
      return;
    }
    notify(next ? c.okUnlisted : c.okRelisted);
    onChanged();
  }

  async function doMove() {
    if (busy) return;
    if (!when) {
      setErr(c.errDate);
      return;
    }
    setBusy(true);
    /* The WALL TIME, as picked — the API reads it as Tunis time, exactly like
       creating a class (never converted in the browser's zone). */
    const res = await rescheduleClass({ classId: k.id, scheduledAt: when }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setErr(messageFor(res?.error));
      return;
    }
    setDialog("none");
    notify(c.okMoved(res.notified ?? 0));
    onChanged();
  }

  const taken = Math.max(0, k.seats - k.seats_left);
  return (
    <li className="mc-row" data-e2e="class-row" data-class-id={k.id}>
      <span className="thumb mc-thumb" aria-hidden="true">
        <b>{k.day}</b>
        <span>{monthLabel(k.month, locale)}</span>
      </span>
      <div className="mc-main">
        <Link href={`/class/${k.id}`} className="mc-title">
          <UserText>{k.title}</UserText>
        </Link>
        <div className="mc-meta">
          <time dateTime={k.starts_at}>{k.day} {monthLabel(k.month, locale)} · {k.time}</time>
          {/* espace prof v2 · phase 6: the unit is translated (AR read « min 90 »). */}
          {k.duration_min ? <span>{k.duration_min} {t.common.min}</span> : null}
          <span className="hp-num">{c.seats(taken, k.seats)}</span>
          <span className="hp-num">{k.price_tnd} TND</span>
          <PhaseTag k={k} c={c} />
          {k.unlisted && <span className="chip chip-sand whitespace-nowrap" data-e2e="class-unlisted">{c.unlistedTag}</span>}
          {/* december-sprint · E (D18): a text button in the meta line, not a seventh action button. */}
          {shareable && (
            <button type="button" className="linklike linklike-inline text-[13px] mc-unlisted-toggle" onClick={() => void doUnlisted()} disabled={busy} data-e2e="class-unlisted-toggle">
              {k.unlisted ? c.relist : c.unlist}
            </button>
          )}
        </div>
      </div>
      <div className="mc-actions" role="group" aria-label={c.actions(k.title)}>
        {/* live-fixes-3 · A1: the way into the class — ochre from 30 min before the start. */}
        <StartSessionLink cls={k} />
        {k.status !== "cancelled" && (k.phase === "live" || k.phase === "done") && (
          <Link href={`/dashboard/classes/${k.id}`} className="btn btn-ghost btn-sm" data-e2e="class-attendance">{c.attendance}</Link>
        )}
        <Link href={`/dashboard/new-class?from=${encodeURIComponent(k.id)}`} className="btn btn-ghost btn-sm" data-e2e="class-duplicate">
          <CopyIcon />
          {c.duplicate}
        </Link>
        {actionable && (
          <>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setWhen(toWallInput(k.starts_at)); // start from the class's own time, in Tunis
                setErr(null);
                setDialog("move");
              }}
              data-e2e="class-edit"
            >
              {c.edit}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDialog("cancel")} data-e2e="class-cancel">
              {c.cancel}
            </button>
          </>
        )}
        {shareable && (
          /* ep2:share-slot — growth (phase 3): the share sheet for this class (copy, QR, networks). */
          <ShareButton kind="class" classId={k.id} classTitle={k.title} startsAt={k.starts_at} />
        )}
      </div>

      <ConfirmDialog
        open={dialog === "cancel"}
        title={c.confirmCancel}
        confirmLabel={busy ? c.cancelling : c.confirmCancelCta}
        cancelLabel={c.keep}
        onConfirm={doCancel}
        onClose={() => setDialog("none")}
        busy={busy}
      >
        <p>{c.cancelBody}</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={dialog === "move"}
        title={c.confirmMove}
        confirmLabel={busy ? c.moving : c.confirmMoveCta}
        cancelLabel={c.back}
        onConfirm={doMove}
        onClose={() => setDialog("none")}
        busy={busy}
        tone="primary"
      >
        <p className="mb-3">{c.moveBody}</p>
        {dialog === "move" && (
          <DateTimeField value={when} onChange={(w) => { setWhen(w); setErr(null); }} error={err ?? undefined} />
        )}
      </ConfirmDialog>
    </li>
  );
}
