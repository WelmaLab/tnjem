"use client";
import { useState, useEffect, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { Link } from "@/components/Link";
import { useLocale } from "@/components/LocaleProvider";
import { Check, Calendar, Clock, Users, Shield, Back } from "@/components/icons";
import { Spinner } from "@/components/ui";
import { UserText } from "@/components/UserText";
import { getClass } from "@/app/actions";
import { isOpenForBooking, monthLabel, type ClassItem } from "@tnajem/shared";
// espace prof v2 · growth (P5): the priced booking, promotions and the monthly subscription.
import { getMySubscription, getTutorPricing, reserveSeatPriced } from "@/app/actions-growth";
import { formatNumericDate, priceWithPromotion, type MySubscription, type PublicPromotion } from "@tnajem/shared";
import { storedPromoCode } from "@/components/pricing/promo-store";
import { bilingual } from "@/lib/i18n";
import { PaymentStory } from "@/components/PaymentStory"; // phase-a lane L3 (A22)
import { LateCancelNote } from "@/components/checkout/LateCancelNote"; // live-fixes-3 · C
import { publicTutorName } from "@tnajem/shared"; // live-fixes-3 · E
import { useRef } from "react"; // live-fixes-3 · G
// ClicToPay step 6: the card checkout, only when the server page says payments are on.
import { startCardPayment } from "@/app/actions-payments";
import { CGV_ACCEPTANCE } from "@tnajem/shared";
import { PAYMENT_HOLD_MINUTES } from "@tnajem/shared/card-payment";


/* Payments are OFF for the pilot (lib/payments.ts). This screen is a free
   seat reservation, not a checkout: no rails, no card, no "paiement sécurisé".

   The single most important job of this page is to make that unambiguous at the
   moment of commitment — a visitor who thinks a card is about to be charged
   bounces. So the amount Tnajem takes today (0 TND, always, free class or not) is
   the headline, the "no card" line sits directly under it, and the price of the
   paid sessions is framed as something arranged with the tutor.

   Page-local copy — lib/i18n.ts is shared with other screens. */
const copy = bilingual({
  fr: {
    title: "Confirmer ma réservation",
    summary: "Ce que tu réserves",
    who: "Avec",
    loading: "On charge la séance…",
    // t.common.seats(n) renders "1 places" and, at 0, "0 places" — which reads like
    // an invitation to book a class that is already full.
    seats: (n: number) =>
      n <= 0 ? "Complet" : n === 1 ? "1 place restante" : `${n} places restantes`,

    // ── Money (true for the pilot: Tnajem takes nothing, ever, today) ──
    payTitle: "À payer sur Tnajem",
    payAmount: "0 TND",
    // phase-a lane L3 (A22): true today; HOW you will pay is <PaymentStory> below, labelled "Bientôt".
    noCard: "Aucun paiement en ligne pendant le pilote.",
    // phase-a lane L3 (A6): once per student per tutor (D2) — true for every reader.
    freeSession: "Offerte si c'est ta 1ʳᵉ séance avec ce prof.",
    // phase-a lane L3 (A22): the price only — no second payment story.
    paidSession: (p: number) =>
      `Cette séance est à ${p} TND.`,
    nextSessions: (p: number) =>
      `Séances suivantes : ${p} TND, si ça te convient.`,

    // ── What happens next ──
    nextTitle: "Ce qui se passe ensuite",
    next1: "Ta place est bloquée tout de suite.",
    next2: "Le lien de la séance apparaît dans « Mes cours ».",
    next3: "Tu te connectes à l'heure — c'est tout.",
    cancelRule:
      "Annulation gratuite jusqu'à 48h avant le cours, depuis « Mes cours », et toujours dans les 15 min qui suivent ta réservation (sauf à moins de 15 min du début). " // live-fixes-3 · C
      + "Plus tard, tu peux encore annuler — 40 % de la place est alors noté comme "
      + "retenu pour le prof, et rien n'est prélevé pendant le pilote.",

    confirm: "Confirmer ma place",
    confirming: "On réserve ta place…",

    okTitle: "C'est réservé !",
    okBody: "Ta place est confirmée. Retrouve le lien de la séance dans « Mes cours ».",
    okAlready: "Tu avais déjà cette place. Le lien de la séance est dans « Mes cours ».",
    okWhen: "Rendez-vous",
    okCta: "Voir mes cours",

    // ── Dead ends, each with a way out ──
    soldOutTitle: "Cette séance est complète",
    soldOutBody: "Toutes les places sont prises. Trouve une autre séance — il y en a d'autres.",
    closedTitle: "Cette séance n'est plus ouverte à la réservation",
    closedBody: "Elle a déjà commencé, ou elle a été annulée. Trouve une autre séance — il y en a d'autres.",
    otherClasses: "Voir d'autres séances",
    errAuth: "Connecte-toi pour réserver ta place.",
    errFull: "Plus de places pour cette séance.",
    errUnavailable: "Cette séance n'est plus disponible.",
    errConsent: "Il manque l'accord de ton parent ou tuteur pour réserver.",
    errConsentCta: "Donner l'accord",
    errGeneric: "La réservation n'a pas marché. Réessaie dans un instant.",
    signIn: "Se connecter",
    notFound: "Séance introuvable",
    notFoundBody: "Le lien a peut-être expiré, ou le prof a annulé cette séance.",
    // phase-a lane L2 (A24): the server refuses a minor's booking while the pilot is adults only.
    errAdultsOnly: "Le pilote est réservé aux 18 ans et plus : ce compte ne peut pas réserver pour l'instant.",
    // end phase-a lane L2
    // live-fixes-3 · A5: every refusal POST /bookings can send has its own sentence.
    errOwnClass: "C'est ta propre séance.",
    errOwnClassCta: "Démarrer la séance",
    errTooMany: "Trop d'essais d'un coup. Attends une minute, puis réessaie.",
    // VULN-002: re-booking a class just cancelled waits a few minutes; the day's booking changes are capped (never a cancel).
    errRebookCooldown: (min: number) => `Tu viens d'annuler cette séance. Tu pourras la réserver de nouveau dans ${min} min.`,
    errDailyLimit: "Tu as fait beaucoup de réservations et d'annulations aujourd'hui : tu pourras réserver de nouveau demain. Annuler une place reste toujours possible.",
    // espace prof v2 · growth (P5): a promotion on this seat, or a seat covered by the monthly subscription.
    paidPromo: (p: number, was: number, pct: number, end: string) => `Cette séance est à ${p} TND au lieu de ${was} TND (−${pct} % jusqu'au ${end}).`,
    covered: (used: number, n: number) => `Comprise dans ton abonnement mensuel (${used} / ${n} séances utilisées ce mois).`,
    okCovered: "Elle est comprise dans ton abonnement.",
    okPromoGone: "Le code promo ne s'appliquait plus : la place est réservée au prix normal.",
    // ClicToPay step 6 — only with payments on (the `cardPayments` prop).
    cardPayTitle: "À payer maintenant",
    cardAmount: (p: number) => `${p} TND`,
    cardNote: "Paiement par carte bancaire, sur la page sécurisée de la banque. Tnajem ne voit jamais le numéro de ta carte.",
    nothingToPay: "Rien à payer pour cette place.",
    cardNext1: (m: number) => `Ta place est bloquée ${m} minutes, le temps de payer.`,
    cardNext2: "Tu paies sur la page sécurisée de la banque.",
    cardNext3: "Paiement reçu : ta place est confirmée par SMS et e-mail, et le lien de la séance apparaît dans « Mes cours ».",
    cardCancelRule:
      "Annulation gratuite jusqu'à 48h avant le cours, depuis « Mes cours », et toujours dans les 15 min qui suivent ta réservation (sauf à moins de 15 min du début) : tu es remboursé(e) en totalité. "
      + "Plus tard, tu peux encore annuler — 40 % de la place est alors retenu pour le prof et le reste t'est remboursé.",
    cgvRead: "Lire les conditions",
    payCta: "Payer par carte",
    paying: "On ouvre la page de paiement…",
    errPayStart: "Le paiement n'a pas pu démarrer. Ta place reste réservée quelques minutes : réessaie dans un instant.",
    errPayExpired: "Le délai pour payer cette place est dépassé : elle va être libérée. Réessaie dans quelques minutes s'il reste des places.",
    errPayTooLate: "La séance commence dans moins de 15 minutes : il n'est plus possible de la payer en ligne. Ta place va être libérée et rien n'a été débité.",
  },
  ar: {
    title: "أكّد حجزي",
    summary: "شنوّة قاعد تحجز",
    who: "مع",
    loading: "قاعدين نحمّلو الحصة…",
    seats: (n: number) =>
      n <= 0 ? "كامل" : n === 1 ? "بلاصة وحدة تبقات" : n === 2 ? "زوز بلايص تبقاو" : `${n} بلايص تبقاو`,

    payTitle: "اللي تخلّصو في Tnajem",
    payAmount: "0 د.ت",
    noCard: "ما فماش خلاص أونلاين في فترة التجربة.", // phase-a lane L3 (A22)
    freeSession: "فابور كان هي أول حصة ليك مع هالأستاذ.", // phase-a lane L3 (A6)
    paidSession: (p: number) =>
      `الحصة هاذي بـ ${p} د.ت.`, // phase-a lane L3 (A22) · phase-a lane L6 (A18.derija-2)
    nextSessions: (p: number) =>
      `الحصص الموالية : ${p} د.ت، كان عجبك.`,

    nextTitle: "شنوّة يصير من بعد",
    next1: "بلاصتك تتحجز في الحين.",
    next2: "رابط الحصة يبان في « حصصي ».",
    next3: "تدخل في الوقت — وهذا الكل.",
    cancelRule:
      "الإلغاء مجاني حتى 48 ساعة قبل الحصة، من « حصصي »، وديما في الـ15 دقيقة اللي بعد الحجز (إلّا كان الحصة تبدا في أقل من 15 دقيقة). " // live-fixes-3 · C
      + "من بعد تنجّم برك تلغي — وقتها \u206640 %\u2069 من البلاصة يتسجّل كمستحق "
      + "للأستاذ، وما يتخصم حتى مليم في فترة التجربة.",

    confirm: "أكّد مكاني",
    confirming: "قاعدين نحجزو بلاصتك…",

    okTitle: "حجزت بلاصتك!", // phase-a lane L6 (A18.derija-2)
    okBody: "مكانك مؤكّد. تلقى رابط الحصة في « حصصي ».",
    okAlready: "مكانك كان محجوز من قبل. رابط الحصة في « حصصي ».",
    okWhen: "الموعد",
    okCta: "شوف حصصي",

    soldOutTitle: "الحصة هاذي كاملة", // phase-a lane L6 (A18.derija-2)
    soldOutBody: "الأماكن الكل تحجزو. لوّج على حصة أخرى — فما غيرها.",
    closedTitle: "الحصة هاذي ما عادش تتحجز", // phase-a lane L6 (A18.derija-2)
    closedBody: "الحصة بدات ولا تلغات. لوّج على حصة أخرى — فما غيرها.",
    otherClasses: "شوف حصص أخرى",
    errAuth: "تسجّل الدخول باش تحجز مكانك.",
    errFull: "ما عادش فما أماكن في هاذي الحصة.",
    errUnavailable: "الحصة هاذي ما عادش موجودة.", // phase-a lane L6 (A18.derija-2)
    errConsent: "لازم موافقة وليّك باش تنجّم تحجز.",
    errConsentCta: "أعطي الموافقة",
    errGeneric: "الحجز ما مشاش. عاود حاول بعد شويّة.",
    signIn: "تسجيل الدخول",
    notFound: "الحصة ما تلقاتش",
    notFoundBody: "يمكن الرابط فات وقتو، ولا الأستاذ لغى الحصة.",
    // phase-a lane L2 (A24): the server refuses a minor's booking while the pilot is adults only.
    errAdultsOnly: "فترة التجربة كان للي عندهم 18 سنة ولا أكثر : الحساب هذا ما ينجّمش يحجز توّا.",
    // end phase-a lane L2
    // live-fixes-3 · A5
    errOwnClass: "هاذي حصتك إنت.",
    errOwnClassCta: "ابدا الحصة",
    errTooMany: "برشا محاولات في مرّة. استنّى دقيقة وعاود.",
    // VULN-002
    errRebookCooldown: (min: number) => `توّا لغيت الحصة هاذي. تنجّم تحجزها من جديد بعد ${min} دقيقة.`,
    errDailyLimit: "عملت برشا حجوزات وإلغاءات اليوم : تنجّم تحجز من جديد غدوة. إلغاء بلاصة ديما ممكن.",
    paidPromo: (p: number, was: number, pct: number, end: string) => `الحصة هاذي بـ ${p} د.ت عوض ${was} د.ت (\u2066−${pct} %\u2069 حتى لـ ${end}).`,
    covered: (used: number, n: number) => `محسوبة في الاشتراك الشهري متاعك (${used} / ${n} حصص استعملتهم هالشهر).`,
    okCovered: "محسوبة في الاشتراك متاعك.",
    okPromoGone: "الكود ما عادش يتطبّق : البلاصة تحجزت بالسوم العادي.",
    // ClicToPay step 6
    cardPayTitle: "اللي تخلّصو توّا",
    cardAmount: (p: number) => `${p} د.ت`,
    cardNote: "الخلاص بالكارطة البنكية، في الصفحة المؤمّنة متاع البنك. Tnajem عمرو ما يشوف نومرو الكارطة متاعك.",
    nothingToPay: "ما فما شي باش تخلّصو على البلاصة هاذي.",
    cardNext1: (m: number) => `بلاصتك تتحجزلك ${m} دقيقة، الوقت باش تخلّص.`,
    cardNext2: "تخلّص في الصفحة المؤمّنة متاع البنك.",
    cardNext3: "كيف يوصل الخلاص : بلاصتك تتأكّد بـ SMS وإيميل، ورابط الحصة يبان في « حصصي ».",
    cardCancelRule:
      "الإلغاء مجاني حتى 48 ساعة قبل الحصة، من « حصصي »، وديما في الـ15 دقيقة اللي بعد الحجز (إلّا كان الحصة تبدا في أقل من 15 دقيقة) : المبلغ يترجعلك الكل. "
      + "من بعد تنجّم برك تلغي — وقتها \u206640 %\u2069 من البلاصة يتخلّى للأستاذ والباقي يترجعلك.",
    cgvRead: "اقرا الشروط",
    payCta: "خلّص بالكارطة",
    paying: "قاعدين نحلّو صفحة الخلاص…",
    errPayStart: "الخلاص ما بداش. بلاصتك تبقى محجوزة شويّة دقايق : عاود بعد لحظة.",
    errPayExpired: "وقت الخلاص على البلاصة هاذي وفى : باش تتحرّر. عاود بعد شويّة دقايق كان مازالت بلايص.",
    errPayTooLate: "الحصّة تبدا في أقل من 15 دقيقة : ما عادش تنجّم تخلّصها أونلاين. بلاصتك باش تتحرّر وحتى مبلغ ما تنحّى.",
  },
});

/* ---------- confetti ---------- */
const CONFETTI_COLORS = ["var(--ochre)", "var(--green)", "var(--blue)", "var(--amber)"];

function Confetti() {
  const pieces = Array.from({ length: 12 }, (_, i) => ({
    key: i,
    color: CONFETTI_COLORS[i % 4],
    // named `start` to match the insetInlineStart it feeds — as `left` it read
    // like a physical CSS property in an inline style object, which it is not.
    start: 20 + Math.random() * 60,
    delay: Math.random() * 0.35,
    size: 7 + Math.random() * 5,
  }));
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: `
        @keyframes confetti-pop {
          0%   { opacity: 0; transform: translateY(0)    scale(.4) rotate(0deg);   }
          25%  { opacity: 1; }
          100% { opacity: 0; transform: translateY(-70px) scale(1.1) rotate(200deg); }
        }
      `}} />
      {pieces.map((p) => (
        <span
          key={p.key}
          aria-hidden="true"
          style={{
            position: "absolute",
            width: p.size,
            height: p.size,
            borderRadius: 2,
            background: p.color,
            insetInlineStart: `${p.start}%`,
            top: 110, // live-fixes-3 · G: around the badge, now that the content starts at the top
            animationName: "confetti-pop",
            animationDuration: "0.95s",
            animationTimingFunction: "ease-out",
            animationFillMode: "forwards",
            animationDelay: `${p.delay}s`,
            pointerEvents: "none",
          }}
        />
      ))}
    </>
  );
}

/* ---------- success overlay ---------- */
function SuccessOverlay({
  show, okTitle, okBody, whenLabel, when, whenIso, okCta,
}: {
  show: boolean; okTitle: string; okBody: string; whenLabel: string; when: string; whenIso: string; okCta: string;
}) {
  /* live-fixes-3 · G: the confirm button sits at the BOTTOM of a long page, and the
     success used to render with the page still scrolled there — « C'est réservé ! »
     off-screen, focus on a now-disabled button. On success (new or already booked):
     back to the top — instantly when the reader asked for reduced motion — and focus
     on the heading, so a screen reader starts at the news and the next Tab reaches
     « Voir mes cours ». preventScroll: the scroll above is the one that happens. */
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!show) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: reduce ? "instant" : "smooth" });
    titleRef.current?.focus({ preventScroll: true });
  }, [show]);
  if (!show) return null;
  return (
    <div className="ck-success" role="status" aria-live="polite" data-e2e="checkout-success">
      <Confetti />

      <div className="ck-success-badge">
        <style dangerouslySetInnerHTML={{ __html: `
          @keyframes draw-check { to { stroke-dashoffset: 0; } }
          .succ-check {
            stroke-dasharray: 40;
            stroke-dashoffset: 40;
            animation: draw-check .55s .15s forwards;
          }
        `}} />
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
          style={{ width: 50, height: 50, stroke: "#fff", fill: "none", strokeWidth: 3.4, strokeLinecap: "round", strokeLinejoin: "round" }}
        >
          <polyline points="5 13 10 18 19 7" className="succ-check" />
        </svg>
      </div>

      <h2 className="ck-success-title" ref={titleRef} tabIndex={-1} data-e2e="checkout-success-title">{okTitle}</h2>
      <p className="ck-success-body">{okBody}</p>

      {/* The one thing they need to remember when they close this screen. */}
      <div className="ck-success-when">
        <Calendar />
        <span>
          <b>{whenLabel}</b> <time dateTime={whenIso}>{when}</time>
        </span>
      </div>

      <Link href="/student" className="btn btn-primary ck-success-cta">
        {okCta}
      </Link>
    </div>
  );
}

/* ---------- main ---------- */
export default function CheckoutInner({ cardPayments = false }: { cardPayments?: boolean } = {}) {
  const { t, locale } = useLocale();
  const c = copy[locale];
  const searchParams = useSearchParams();
  const classId = searchParams.get("class") ?? "";

  const [cls, setCls] = useState<ClassItem | null | undefined>(undefined);
  useEffect(() => {
    if (!classId) { setCls(null); return; }
    getClass(classId).then(setCls).catch(() => setCls(null));
  }, [classId]);

  const [done, setDone] = useState<null | "new" | "already">(null);
  const [busy, setBusy] = useState(false);

  /* espace prof v2 · growth (P5): the price this seat will be RECORDED at — the
     tutor's live public promotions and a ?promo= code this tab validated for them
     (pricing.ts, the function the API books with) — and whether the student's
     monthly subscription covers it. A hint only: POST /bookings decides. */
  const [promos, setPromos] = useState<PublicPromotion[]>([]);
  const [promoCode, setPromoCode] = useState<string | null>(null);
  const [sub, setSub] = useState<MySubscription | null>(null);
  const [doneNote, setDoneNote] = useState<string | null>(null);
  const tutorSlug = cls?.tutor_slug ?? null;
  useEffect(() => {
    if (!tutorSlug) return;
    const code = searchParams.get("promo") ?? storedPromoCode(tutorSlug);
    getTutorPricing(tutorSlug, code, classId).then((r) => { // december-sprint · E (D18): + the class id
      const list = r?.promotions ?? [];
      if (code && r?.code?.state === "ok" && r.code.promotion) {
        setPromos([...list, r.code.promotion]);
        setPromoCode(code);
      } else setPromos(list);
    }).catch(() => {});
    getMySubscription(tutorSlug).then((r) => setSub(r.ok ? (r.subscription ?? null) : null)).catch(() => {});
  }, [tutorSlug, searchParams, classId]);
  const [err, setErr] = useState<"auth" | "full" | "unavailable" | "consent" | "adults" | "own" | "toomany" | "cooldown" | "daily" | "paystart" | "payexpired" | "paytoolate" | "generic" | null>(null); // phase-a lane L2 (A24): "adults" · live-fixes-3 · A5: "own", "toomany" · VULN-002: "cooldown", "daily"
  const [errWaitMin, setErrWaitMin] = useState(1); // VULN-002: the cooldown left, in whole minutes

  // ClicToPay step 6: the CGV box, required before any card payment.
  const [cgv, setCgv] = useState(false);

  /* ClicToPay step 6: the held seat → the bank's page. The API decides the amount and
     whether there is anything to pay; this only follows its answer. On success the
     browser leaves for the bank (busy stays on: nothing else to do here). */
  const goPay = useCallback(async (bookingId: string) => {
    setBusy(true);
    let r: Awaited<ReturnType<typeof startCardPayment>>;
    try {
      r = await startCardPayment({ bookingId, locale });
    } catch {
      setBusy(false);
      setErr("paystart");
      return;
    }
    if (r.ok) {
      window.location.assign(r.formUrl);
      return;
    }
    setBusy(false);
    if (r.error === "already-paid") setDone("already");
    else if (r.error === "expired") setErr("payexpired");
    else if (r.error === "too-late") setErr("paytoolate"); // review 18 Dec · H5
    else if (r.error === "too-many-requests") setErr("toomany");
    else if (r.error === "not-authenticated") setErr("auth");
    else setErr("paystart");
  }, [locale]);

  const handleConfirm = useCallback(async () => {
    setErr(null);
    setBusy(true);
    /* phase-a lane L3 (A7): a server failure is now a real failure (the API no
       longer answers "already booked" for it), and it rejects the action. Without
       this catch the button stayed busy forever and nothing was said. */
    let res: Awaited<ReturnType<typeof reserveSeatPriced>>;
    try {
      // espace prof v2 · growth (P5): the same POST /bookings, carrying the visitor's promo code.
      res = await reserveSeatPriced({ classId, promoCode });
    } catch {
      setBusy(false);
      setErr("generic");
      return;
    }
    setBusy(false);
    // ClicToPay step 6: a priced seat with payments on is held, then paid — not « réservé » yet.
    if (res.ok && cardPayments && res.paymentDue && res.bookingId) {
      await goPay(res.bookingId);
      return;
    }
    if (res.ok) {
      setDoneNote(res.covered ? c.okCovered : res.promoNotice ? c.okPromoGone : null);
      setDone(res.already ? "already" : "new");
      return;
    }
    if (res.error === "not-authenticated") setErr("auth");
    else if (res.error === "full") setErr("full");
    else if (res.error === "unavailable" || res.error === "not-found") setErr("unavailable");
    // live-fixes-3 · A5: the tutor's own class (no self-booking) — not « réessaie ».
    else if (res.error === "own-class") setErr("own");
    else if (res.error === "too-many-requests") setErr("toomany");
    // VULN-002: a re-booking right after a cancel, and the day's booking changes spent.
    else if (res.error === "rebook-cooldown") {
      setErrWaitMin(Math.max(1, Math.ceil((res.retryAfter ?? 60) / 60)));
      setErr("cooldown");
    } else if (res.error === "daily-limit") setErr("daily");
    // Guardian consent (INPDP) is enforced server-side in reserveSeat. Retrying
    // can never fix it — send them to the consent form and back to this class.
    else if (res.error === "needs-consent") setErr("consent");
    else if (res.error === "adults-only") setErr("adults"); // phase-a lane L2 (A24): retrying never fixes it
    else setErr("generic");
  }, [classId, promoCode, c, cardPayments, goPay]);

  /* Page-scoped styles. --fd (Space Grotesk) has no Arabic glyphs and its negative
     tracking severs Arabic joins, so every display-font surface here has an RTL
     fallback — which inline styles could not express. */
  const styles = (
    <style dangerouslySetInnerHTML={{ __html: `
      /* Display font. No RTL override here: globals.css redefines --fd → --fa and
         zeroes letter-spacing under html[dir="rtl"], which covers all of these. */
      .ck-h1,.ck-success-title{font-family:var(--fd)}

      .ck-wrap{position:relative;width:100%;max-width:560px;margin-inline:auto}
      .ck-head{display:flex;align-items:center;gap:12px;margin-bottom:22px}
      .ck-head .iconbtn{flex:none}
      .ck-h1{font-size:clamp(18px,3vw,22px);font-weight:700;letter-spacing:-.4px;line-height:1.25;min-width:0}

      /* ── what you're booking ── */
      .ck-class{flex-direction:row;gap:13px;align-items:flex-start;margin-bottom:16px}
      /* live-fixes-3 · I: the badge is solid blue with white text — the month follows it,
         not .thumb span's grey (1.2:1 on --blue), as on the class page (.cd-when). */
      .ck-class .thumb span{color:inherit}
      .ck-class-main{flex:1 1 0;min-width:0}
      .ck-class-title{
        font-weight:700;font-size:15px;line-height:1.35;margin-bottom:5px;overflow-wrap:anywhere;
        /* Two lines, then ellipsis — never a single truncated line: at the moment of
           commitment the student has to be able to read what they are booking. */
        display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
      }
      .ck-class-who{color:var(--muted);font-size:13px;margin-top:5px;overflow-wrap:anywhere}
      .ck-soldout{color:var(--rose);font-weight:700}

      /* ── money ── */
      .ck-pay{margin-bottom:16px}
      .ck-pay-row{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap}
      .ck-pay-label{font-size:13.5px;color:var(--ink2);font-weight:600;min-width:0}
      /* live-fixes-3 · F: the figure face (--fn) with tabular figures — the LIVE_FIXES_1 C1 rule.
         It was --fd (Space Grotesk), whose « 0 TND » reads as a monospace font. */
      .ck-pay-amount{font-family:var(--fn);font-variant-numeric:tabular-nums;font-size:30px;font-weight:700;letter-spacing:-1px;color:var(--green-ink);white-space:nowrap;line-height:1.1}
      .ck-pay-note{display:flex;gap:8px;align-items:center;margin-top:8px;font-size:13px;font-weight:700;color:var(--green-ink)}
      .ck-pay-note .ic{width:16px;height:16px;color:var(--green);flex:none}
      .ck-pay-detail{margin-top:12px;padding-top:12px;border-top:1px solid var(--line);
        font-size:13px;color:var(--muted);line-height:1.6}
      .ck-pay-detail b{color:var(--ink2);display:block;margin-bottom:2px}

      /* ── what happens next ── */
      .ck-next{background:var(--blue50);border:1px solid var(--lineCool);border-radius:var(--r);
        padding:15px 16px;margin-bottom:14px}
      .ck-next-title{font-size:13px;font-weight:700;color:var(--ink);margin-bottom:10px}
      .ck-steps{list-style:none;display:grid;gap:9px;margin:0;padding:0}
      .ck-steps li{display:flex;gap:10px;align-items:flex-start;font-size:13px;line-height:1.5;color:var(--ink2)}
      .ck-steps .ic{width:15px;height:15px;color:var(--blue);flex:none;margin-top:2px}

      /* Phase A+ (U1): the cancellation rule is information, in blue (was green). */
      .ck-cancel{display:flex;gap:9px;align-items:flex-start;background:var(--blue50);border-radius:13px;
        padding:12px 13px;font-size:13px;color:var(--blue700);line-height:1.55;margin-bottom:20px}
      .ck-cancel .ic{color:var(--blue);flex:none;margin-top:1px;width:17px;height:17px}

      /* ── errors / dead ends ── */
      .ck-alert{background:var(--rose50);border:1px solid var(--rose300);color:var(--rose700);border-radius:12px;
        padding:12px 14px;font-size:13px;line-height:1.55;margin-bottom:12px;text-align:center}
      .ck-alert a{color:var(--blue);font-weight:700;text-decoration:underline}
      .ck-cta{min-height:52px}
      .ck-cgv{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 12px;
        font-size:13.5px;line-height:1.5;color:var(--ink2);margin-bottom:12px}
      .ck-cgv label{display:flex;gap:9px;align-items:flex-start;cursor:pointer}
      .ck-cgv input{width:18px;height:18px;margin-top:2px;flex:none;accent-color:var(--blue)}
      .ck-cgv a{color:var(--blue);font-weight:700;text-decoration:underline}
      .ck-foot{margin-bottom:32px}
      .ck-state{text-align:center;max-width:460px;margin-inline:auto}
      .ck-state p{font-size:13.5px;color:var(--muted);line-height:1.6;margin:8px 0 18px}
      .ck-state .btn{max-width:240px;margin-inline:auto}

      /* ── success ── */
      .ck-success{
        position:absolute;inset:0;background:var(--cream);display:flex;flex-direction:column;
        align-items:center;justify-content:flex-start;text-align:center;
        padding:40px clamp(20px,5vw,48px);z-index:40;border-radius:inherit;
        animation:rise .45s cubic-bezier(.2,.7,.2,1);
      }
      /* Each content child sits above the confetti. NOT a universal child rule:
         that would also hit the absolutely-positioned confetti pieces and
         un-position them. */
      .ck-success-badge,.ck-success-title,.ck-success-body,.ck-success-when,.ck-success-cta{
        position:relative;z-index:2;
      }
      .ck-success-badge{width:92px;height:92px;border-radius:50%;background:var(--green);
        display:grid;place-items:center;margin-bottom:20px;box-shadow:0 16px 32px -10px rgba(27,156,111,.75)}
      .ck-success-title{font-size:24px;letter-spacing:-.5px;margin-bottom:10px}
      /* live-fixes-3 · G: the overlay covers the WHOLE page, which is long on a phone —
         centred, its news sat mid-page, below the fold even at the top. It reads from the
         top (justify-content above), and focus, moved to the heading by script after a
         tap, is shown on :focus, not only :focus-visible. */
      .ck-success-title:focus{outline:2px solid var(--blue);outline-offset:4px;border-radius:6px}
      .ck-success-body{color:var(--muted);font-size:14px;line-height:1.65;max-width:300px;margin-bottom:16px}
      .ck-success-when{display:flex;gap:8px;align-items:center;justify-content:center;
        background:var(--blue50);color:var(--ink2);border-radius:999px;padding:8px 14px;
        font-size:13px;margin-bottom:24px;max-width:100%;flex-wrap:wrap}
      .ck-success-when .ic{width:15px;height:15px;color:var(--blue);flex:none}
      .ck-success-cta{width:100%;max-width:220px}
    `}} />
  );

  if (cls === undefined) {
    return (
      <>
        {styles}
        <div
          role="status"
          aria-live="polite"
          className="ck-state"
          style={{ minHeight: 240, display: "grid", placeItems: "center" }}
        >
          <div>
            <Spinner />
            <p style={{ margin: 0 }}>{c.loading}</p>
          </div>
        </div>
      </>
    );
  }
  if (cls === null) {
    return (
      <>
        {styles}
        <div className="u-card u-card-pad ck-state">
          <h1 className="ck-h1">{c.notFound}</h1>
          <p>{c.notFoundBody}</p>
          <Link href="/explore" className="btn btn-primary">
            {t.nav.explore}
          </Link>
        </div>
      </>
    );
  }

  const month = monthLabel(cls.month, locale);
  const whenLine = `${cls.day} ${month} · ${cls.time}`;
  /* Started, finished or cancelled → nothing to confirm. Checked at render against
     the clock; if the class starts while this screen is open, the button still
     reaches reserveSeat, and the server refuses it ("unavailable" below). */
  const closed = !isOpenForBooking(cls);
  const soldOut = !closed && cls.seats_left <= 0;
  // espace prof v2 · growth (P5): what the seat will cost (pricing.ts), or that the subscription covers it.
  const quote = priceWithPromotion({ kind: "class", id: cls.id, priceTnd: cls.price_tnd }, promos, { code: promoCode });
  const at = Date.parse(cls.starts_at);
  const coveredHint = Boolean(
    sub && sub.status === "active" && sub.periodStart && sub.periodEnd &&
    at >= Date.parse(sub.periodStart) && at < Date.parse(sub.periodEnd) && sub.usedThisPeriod < sub.sessionsPerMonth,
  );
  /* ClicToPay step 6. cardMode: payments on and this seat costs something — the screen
     is a card checkout. needsCgv: payments on and the seat MAY cost something (a free
     first session the student turns out not to be eligible for is priced by the API),
     so the box is ticked before any reservation that could lead to a payment. */
  const cardMode = cardPayments && !cls.is_free_first && !coveredHint && quote.finalTnd > 0;
  const needsCgv = cardPayments && !coveredHint && cls.price_tnd > 0;

  return (
    <div className="ck-wrap">
      {styles}

      {/* Title + back */}
      <div className="ck-head">
        <Link href={`/class/${cls.id}`} className="iconbtn" aria-label={t.common.back}>
          <Back />
        </Link>
        <h1 className="ck-h1">{c.title}</h1>
      </div>

      {/* What you're booking */}
      <div className="sec" style={{ marginBottom: 10 }}>
        <span>{c.summary}</span>
      </div>

      <div className="u-card u-card-pad ck-class">
        <time className="thumb" dateTime={cls.starts_at} style={{ background: "var(--blue)", color: "#fff" }}>
          <b>{cls.day}</b>
          <span>{month}</span>
        </time>
        <div className="ck-class-main">
          <UserText as="div" className="ck-class-title">{cls.title}</UserText>
          <div className="metaline">
            <span>
              <Clock />
              <time dateTime={cls.starts_at}>{cls.time}</time> · {cls.duration_min} {t.common.min}
            </span>
            <span className={soldOut ? "ck-soldout" : undefined}>
              <Users />
              {c.seats(cls.seats_left)}
            </span>
          </div>
          {cls.tutor_name && (
            <div className="ck-class-who">
              {c.who} <UserText>{publicTutorName(cls.tutor_name)}</UserText>{/* live-fixes-3 · E: « Walid T. » */}
            </div>
          )}
        </div>
      </div>

      {/* Money. Tnajem charges nothing today — free class or paid — because there is
          no payment rail in the pilot. Saying that plainly, as the headline number,
          is the whole reassurance story of this screen. */}
      <div className="panel panel-pad ck-pay">
        <div className="ck-pay-row">
          <span className="ck-pay-label">{cardMode ? c.cardPayTitle : c.payTitle}</span>
          <span className="ck-pay-amount">{cardMode ? c.cardAmount(quote.finalTnd) : c.payAmount}</span>
        </div>
        <div className="ck-pay-note">
          <Shield />
          <span>{cardMode ? c.cardNote : cardPayments ? c.nothingToPay : c.noCard}</span>
        </div>
        <div className="ck-pay-detail">
          {cls.is_free_first ? (
            <>
              <b>{c.freeSession}</b>
              {cls.price_tnd > 0 && c.nextSessions(cls.price_tnd)}
            </>
          ) : coveredHint ? (
            // espace prof v2 · growth (P5): the monthly subscription covers this seat.
            <b>{c.covered(sub?.usedThisPeriod ?? 0, sub?.sessionsPerMonth ?? 0)}</b>
          ) : quote.promotion && quote.endsAt ? (
            c.paidPromo(quote.finalTnd, quote.baseTnd, quote.percent, formatNumericDate(quote.endsAt))
          ) : (
            c.paidSession(cls.price_tnd)
          )}
          {/* phase-a lane L3 (A22): the one payment story, labelled "Bientôt" while payments are off. */}
          <div className="mt-2">
            <PaymentStory locale={locale} enabled={cardPayments} />
          </div>
        </div>
      </div>

      {/* What happens after the tap — removes the "and then what?" hesitation. */}
      <div className="ck-next">
        <div className="ck-next-title">{c.nextTitle}</div>
        <ol className="ck-steps">
          <li><Check /><span>{cardMode ? c.cardNext1(PAYMENT_HOLD_MINUTES) : c.next1}</span></li>
          <li><Check /><span>{cardMode ? c.cardNext2 : c.next2}</span></li>
          <li><Check /><span>{cardMode ? c.cardNext3 : c.next3}</span></li>
        </ol>
      </div>

      {/* The one rule that actually binds: 48h free, 40% retained after */}
      <div className="ck-cancel">
        <Calendar />
        <span>{cardMode ? c.cardCancelRule : c.cancelRule}</span>
      </div>
      {/* live-fixes-3 · C: inside 48 h, said before confirming (a client island; nothing for a seat that costs nothing). */}
      {!closed && !soldOut && <LateCancelNote startsAt={cls.starts_at} priceTnd={coveredHint ? 0 : quote.finalTnd} locale={locale} className="lcn-ck" />}

      {/* Errors — every one of them offers the next move. */}
      {err && (
        <div role="alert" className="ck-alert">
          {err === "auth"
            ? c.errAuth
            : err === "full"
              ? c.errFull
              : err === "unavailable"
                ? c.errUnavailable
                : err === "consent"
                  ? c.errConsent
                  : err === "adults" // phase-a lane L2 (A24)
                    ? c.errAdultsOnly
                    : err === "own" // live-fixes-3 · A5
                      ? c.errOwnClass
                      : err === "toomany"
                        ? c.errTooMany
                        : err === "cooldown" // VULN-002
                          ? c.errRebookCooldown(errWaitMin)
                          : err === "daily"
                            ? c.errDailyLimit
                            : err === "paystart" // ClicToPay step 6
                              ? c.errPayStart
                              : err === "payexpired"
                                ? c.errPayExpired
                                : err === "paytoolate" // review 18 Dec · H5
                                  ? c.errPayTooLate
                                  : c.errGeneric}
          {err === "own" && (
            <>
              {" "}
              <Link href={`/live/${cls.id}`}>{c.errOwnClassCta}</Link>
            </>
          )}
          {err === "auth" && (
            <>
              {" "}
              <Link href={`/auth?next=${encodeURIComponent(`/checkout?class=${cls.id}`)}`}>
                {c.signIn}
              </Link>
            </>
          )}
          {err === "consent" && (
            <>
              {" "}
              <Link href={`/auth/consent?next=${encodeURIComponent(`/checkout?class=${cls.id}`)}`}>
                {c.errConsentCta}
              </Link>
            </>
          )}
          {(err === "full" || err === "unavailable") && (
            <>
              {" "}
              <Link href="/explore">{c.otherClasses}</Link>
            </>
          )}
        </div>
      )}

      {/* Confirm — or an honest way out when the seats are already gone. Letting a
          student tap into a guaranteed "full" error is a dead end we can see coming. */}
      <div className="ck-foot">
        {closed || soldOut ? (
          <div className="u-card u-card-pad ck-state" style={{ marginBottom: 0 }}>
            <h2 className="ck-h1" style={{ fontSize: 16 }}>{closed ? c.closedTitle : c.soldOutTitle}</h2>
            <p>{closed ? c.closedBody : c.soldOutBody}</p>
            <Link href="/explore" className="btn btn-primary">{c.otherClasses}</Link>
          </div>
        ) : (
          <>
            {/* ClicToPay step 6: required before anything that can lead to a card payment. */}
            {needsCgv && (
              <div className="ck-cgv">
                <label>
                  <input type="checkbox" checked={cgv} onChange={(e) => setCgv(e.target.checked)} data-e2e="checkout-cgv" />
                  <span>{CGV_ACCEPTANCE[locale]}</span>
                </label>
                <Link href="/terms" target="_blank" rel="noopener">{c.cgvRead}</Link>
              </div>
            )}
            <button
              className="btn btn-primary ck-cta"
              onClick={handleConfirm}
              disabled={busy || done !== null || (needsCgv && !cgv)}
              aria-busy={busy}
              data-e2e={cardMode ? "checkout-pay" : undefined}
            >
              {!cardMode && <Check />}
              <span>{cardMode ? (busy ? c.paying : c.payCta) : busy ? c.confirming : c.confirm}</span>
            </button>
          </>
        )}
      </div>

      <SuccessOverlay
        show={done !== null}
        okTitle={c.okTitle}
        okBody={done === "already" ? c.okAlready : doneNote ? `${c.okBody} ${doneNote}` : c.okBody}
        whenLabel={c.okWhen}
        when={whenLine}
        whenIso={cls.starts_at}
        okCta={c.okCta}
      />
    </div>
  );
}
