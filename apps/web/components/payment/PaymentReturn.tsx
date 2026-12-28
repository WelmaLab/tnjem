"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "@/components/Link";
import { useLocale } from "@/components/LocaleProvider";
import { Spinner } from "@/components/ui";
import { Calendar } from "@/components/icons";
import { UserText } from "@/components/UserText";
import { bilingual } from "@/lib/i18n";
import { formatNumericDate, tunisClock } from "@tnajem/shared";
import { checkCardPayment, type CheckCardPaymentResult } from "@/app/actions-payments";
import { nextPoll, type PollInput } from "@/lib/payment-poll";

/* The page the bank sends the browser back to. It shows what the API says about
   THIS student's order — never what the URL says. Pending is re-asked every few
   seconds for a minute (the bank can take a moment after 3-D Secure), then the page
   says it keeps checking and keeps asking, less often (lib/payment-poll.ts). A check
   that fails or times out is « still checking », never a failure: only the bank
   saying refused shows one (decision 18 Dec, review M6). The reconciliation job
   finishes it even if this tab is closed. `issue` (the failUrl) changes only the
   waiting sentence. No provider is named here (payment-story.test). */

const copy = bilingual({
  fr: {
    checking: "On vérifie ton paiement auprès de la banque…",
    checkingIssue: "Le paiement ne semble pas être passé. On vérifie auprès de la banque…",
    paidTitle: "Paiement reçu, ta place est confirmée",
    paidBody: "Tu vas recevoir la confirmation par SMS et par e-mail. Le lien de la séance est dans « Mes cours ».",
    paidBodyParent: "La place de ton enfant est confirmée, et il est prévenu.", // pending-list · 6
    parentCta: "Retour à l'espace parent",
    paidWhen: "Rendez-vous",
    paidWith: "avec",
    paidCta: "Voir mes cours",
    refundTitle: "Paiement reçu, mais la place n'est plus disponible",
    refundBody: "Ton paiement est arrivé après la fin du délai de réservation et la place a été prise entre-temps. Tu seras remboursé(e) en totalité ; on te prévient dès que c'est fait.",
    pendingTitle: "Paiement en cours de vérification",
    pendingBody: "La banque n'a pas encore confirmé. Cette page se met à jour toute seule.",
    slowTitle: "On vérifie encore",
    slowBody: "La confirmation prend plus de temps que prévu. Tu peux fermer cette page : si le paiement passe, ta place est confirmée et tu reçois un SMS et un e-mail.",
    failedTitle: "Le paiement n'est pas passé",
    failedBody: "Aucun montant n'a été débité. Ta place reste réservée quelques minutes : tu peux réessayer.",
    retry: "Réessayer le paiement",
    expiredTitle: "Le délai de paiement est dépassé",
    expiredBody: "La place a été libérée. Si elle est encore disponible, tu peux la réserver de nouveau.",
    rebook: "Revoir la séance",
    unknownTitle: "Aucun paiement trouvé",
    unknownBody: "Ce lien ne correspond à aucun paiement de ton compte. Si tu viens de payer, connecte-toi avec le compte qui a réservé.",
    // pending-list · 1: a fiche, a monthly offer, a plan.
    itemPaidTitle: "Paiement reçu",
    itemPaid: { pack: "Le fichier est ouvert dans « Mes fiches ».", monthly: "Ton abonnement est actif. Tu peux réserver ses séances.", plan: "Ton offre est enregistrée." } as Record<string, string>,
    itemRefundTitle: "Paiement reçu, mais il ne peut pas être utilisé",
    itemRefundBody: "Tu seras remboursé(e) en totalité ; l'équipe a été prévenue.",
    itemFailedBody: "Aucun montant n'a été débité. Tu peux réessayer.",
    itemExpiredBody: "La page de paiement n'est plus valable. Rien n'a été débité : tu peux recommencer.",
    itemCta: "Continuer",
    myClasses: "Mes cours",
    explore: "Voir les séances",
    again: "Vérifier de nouveau",
  },
  ar: {
    checking: "قاعدين نثبّتو في الخلاص متاعك مع البنك…",
    checkingIssue: "الخلاص يظهر ما تعداش. قاعدين نثبّتو مع البنك…",
    paidTitle: "الخلاص وصل، بلاصتك مأكّدة",
    paidBody: "باش يوصلك التأكيد بـ SMS و بالإيميل. رابط الحصة في « حصصي ».",
    paidBodyParent: "بلاصة ولدك تأكّدت، ووصلو إعلام.",
    parentCta: "ارجع لفضاء الولي",
    paidWhen: "الموعد",
    paidWith: "مع",
    paidCta: "شوف حصصي",
    refundTitle: "الخلاص وصل، أما البلاصة ما عادش فارغة",
    refundBody: "الخلاص متاعك وصل بعد ما وفى وقت الحجز والبلاصة تاخذت في الأثناء. المبلغ باش يترجعلك الكل، ونعلموك كيف يتعمل.",
    pendingTitle: "قاعدين نثبّتو في الخلاص",
    pendingBody: "البنك مازال ما أكّدش. الصفحة هاذي تتبدّل وحدها.",
    slowTitle: "مازلنا نثبّتو",
    slowBody: "التأكيد طوّل أكثر من العادة. تنجّم تسكّر الصفحة : كان الخلاص يتعدّى، بلاصتك تتأكّد ويوصلك SMS وإيميل.",
    failedTitle: "الخلاص ما تعداش",
    failedBody: "حتى مبلغ ما تنحّى. بلاصتك تبقى محجوزة شويّة دقايق : تنجّم تعاود.",
    retry: "عاود الخلاص",
    expiredTitle: "وقت الخلاص وفى",
    expiredBody: "البلاصة تحرّرت. كان مازالت فارغة، تنجّم تحجزها من جديد.",
    rebook: "شوف الحصة",
    unknownTitle: "ما لقينا حتى خلاص",
    unknownBody: "الرابط هذا ما يتّبع حتى خلاص في الحساب متاعك. كان توّا خلّصت، أدخل بالحساب اللي حجز.",
    itemPaidTitle: "الخلاص وصل",
    itemPaid: { pack: "الملف تحلّ في « ملفاتي ».", monthly: "الاشتراك متاعك فعّال. تنجّم تحجز حصصو.", plan: "العرض متاعك تسجّل." } as Record<string, string>,
    itemRefundTitle: "الخلاص وصل، أما ما ينجّمش يتستعمل",
    itemRefundBody: "المبلغ باش يترجعلك الكل ؛ الفريق في بالو.",
    itemFailedBody: "حتى مبلغ ما تنحّى. تنجّم تعاود.",
    itemExpiredBody: "صفحة الخلاص ما عادتش صالحة. حتى مبلغ ما تنحّى : تنجّم تعاود.",
    itemCta: "كمّل",
    myClasses: "حصصي",
    explore: "شوف الحصص",
    again: "ثبّت من جديد",
  },
});

type View =
  | { kind: "checking" }
  | { kind: "slow"; classId?: string }
  | (Extract<CheckCardPaymentResult, { ok: true }> & { kind: "answer" });

export function PaymentReturn({ reference, issue }: { reference: string; issue: boolean }) {
  const { locale } = useLocale();
  const c = copy[locale];
  const [view, setView] = useState<View>({ kind: "checking" });
  const startedAt = useRef(Date.now());
  const slowPolls = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const ask = useCallback(async () => {
    if (!reference) {
      setView({ kind: "answer", ok: true, status: "unknown" });
      return;
    }
    let r: CheckCardPaymentResult | null = null;
    let input: PollInput;
    try {
      r = await checkCardPayment({ ref: reference, issue });
      // Rate-limited or refused: keep waiting calmly, like a pending answer.
      input = r.ok ? { outcome: "answer", status: r.status } : { outcome: "refused", retryAfterSec: r.retryAfter };
    } catch {
      input = { outcome: "threw" }; // a timeout or a dropped call: we do not know yet
    }
    const step = nextPoll({ elapsedMs: Date.now() - startedAt.current, slowPolls: slowPolls.current }, input);
    slowPolls.current = step.slowPolls;
    if (step.view === "final" && r?.ok) {
      setView({ kind: "answer", ...r });
      return;
    }
    const classId = r?.ok ? r.classId : undefined;
    setView(step.view === "slow" ? { kind: "slow", classId } : { kind: "answer", ok: true, status: "pending", classId });
    if (step.delayMs !== null) timer.current = setTimeout(ask, step.delayMs);
  }, [reference, issue]);

  useEffect(() => {
    void ask();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [ask]);

  const again = () => {
    if (timer.current) clearTimeout(timer.current);
    startedAt.current = Date.now();
    slowPolls.current = 0;
    setView({ kind: "checking" });
    void ask();
  };

  // pending-list · 1: the order was not for a seat — its own words and its own way back.
  const item = view.kind === "answer" && view.status !== "pending" ? view.product : undefined;
  if (item && view.kind === "answer") {
    const paid = view.status === "paid";
    const refund = paid && view.refundNeeded;
    const home = item.kind === "plan" ? "/dashboard/plan" : item.kind === "pack" ? "/student/fiches" : "/student";
    return (
      <div className="prt-wrap" data-e2e="payment-return">
        <style dangerouslySetInnerHTML={{ __html: STYLES }} />
        <div role="status" aria-live="polite">
          <div className="prt-state" data-e2e={`payment-return-item-${refund ? "refund" : view.status}`}>
            <h1>{refund ? c.itemRefundTitle : paid ? c.itemPaidTitle : view.status === "failed" ? c.failedTitle : c.expiredTitle}</h1>
            <p><b><UserText>{item.title}</UserText></b></p>
            <p>{refund ? c.itemRefundBody : paid ? c.itemPaid[item.kind] : view.status === "failed" ? c.itemFailedBody : c.itemExpiredBody}</p>
            <Link href={paid ? home : item.retry} className="btn btn-primary">{paid ? c.itemCta : c.retry}</Link>
          </div>
        </div>
      </div>
    );
  }

  const parent = view.kind === "answer" && view.asParent === true; // pending-list · 6
  return (
    <div className="prt-wrap" data-e2e="payment-return">
      <style dangerouslySetInnerHTML={{ __html: STYLES }} />
      <div role="status" aria-live="polite">
        {view.kind === "checking" && (
          <div className="prt-state">
            <Spinner />
            <p>{issue ? c.checkingIssue : c.checking}</p>
          </div>
        )}

        {view.kind === "slow" && (
          <div className="prt-state" data-e2e="payment-return-slow">
            <Spinner />
            <h1>{c.slowTitle}</h1>
            <p>{c.slowBody}</p>
            <button type="button" className="btn btn-primary" onClick={again}>{c.again}</button>
          </div>
        )}

        {view.kind === "answer" && view.status === "pending" && (
          <div className="prt-state" data-e2e="payment-return-pending">
            <Spinner />
            <h1>{c.pendingTitle}</h1>
            <p>{issue ? c.checkingIssue : c.pendingBody}</p>
          </div>
        )}

        {view.kind === "answer" && view.status === "paid" && !view.refundNeeded && (
          <div className="prt-state prt-ok" data-e2e="payment-return-paid">
            <h1>{c.paidTitle}</h1>
            {view.booking && (
              <div className="prt-when">
                <Calendar />
                <span>
                  <b><UserText>{view.booking.title}</UserText></b>
                  {" — "}
                  <time dateTime={view.booking.at}>{formatNumericDate(view.booking.at)} {tunisClock(view.booking.at)}</time>
                  {view.booking.tutorName ? <> {c.paidWith} <UserText>{view.booking.tutorName}</UserText></> : null}
                </span>
              </div>
            )}
            <p>{parent ? c.paidBodyParent : c.paidBody}</p>
            <Link href={parent ? "/guardian" : "/student"} className="btn btn-primary">{parent ? c.parentCta : c.paidCta}</Link>
          </div>
        )}

        {view.kind === "answer" && view.status === "paid" && view.refundNeeded && (
          <div className="prt-state" data-e2e="payment-return-refund">
            <h1>{c.refundTitle}</h1>
            <p>{c.refundBody}</p>
            <Link href={parent ? "/guardian" : "/student"} className="btn btn-primary">{parent ? c.parentCta : c.myClasses}</Link>
          </div>
        )}

        {view.kind === "answer" && view.status === "failed" && (
          <div className="prt-state" data-e2e="payment-return-failed">
            <h1>{c.failedTitle}</h1>
            <p>{c.failedBody}</p>
            <Link href={parent ? "/guardian" : view.classId ? `/checkout?class=${encodeURIComponent(view.classId)}` : "/student"} className="btn btn-primary">
              {c.retry}
            </Link>
          </div>
        )}

        {view.kind === "answer" && view.status === "expired" && (
          <div className="prt-state" data-e2e="payment-return-expired">
            <h1>{c.expiredTitle}</h1>
            <p>{c.expiredBody}</p>
            <Link href={parent ? "/guardian" : view.classId ? `/class/${encodeURIComponent(view.classId)}` : "/explore"} className="btn btn-primary">
              {parent ? c.parentCta : c.rebook}
            </Link>
          </div>
        )}

        {view.kind === "answer" && view.status === "unknown" && (
          <div className="prt-state" data-e2e="payment-return-unknown">
            <h1>{c.unknownTitle}</h1>
            <p>{c.unknownBody}</p>
            <Link href="/student" className="btn btn-primary">{c.myClasses}</Link>
          </div>
        )}
      </div>
    </div>
  );
}

const STYLES = `
  .prt-wrap{padding:28px 0 40px}
  .prt-state{text-align:center;max-width:480px;margin-inline:auto;display:grid;gap:12px;justify-items:center}
  .prt-state h1{font-size:22px;line-height:1.3;font-weight:800;color:var(--ink);margin:4px 0 0}
  .prt-state p{font-size:14px;color:var(--muted);line-height:1.6;margin:0}
  .prt-state .btn{min-width:220px;margin-top:6px}
  .prt-when{display:flex;gap:9px;align-items:flex-start;background:var(--blue50);border-radius:13px;
    padding:12px 14px;font-size:13.5px;color:var(--ink2);line-height:1.5;text-align:start}
  .prt-when .ic, .prt-when svg{width:17px;height:17px;color:var(--blue);flex:none;margin-top:2px}
`;
