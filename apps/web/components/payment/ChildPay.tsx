"use client";
import { useState } from "react";
import { CGV_ACCEPTANCE, tunisClock } from "@tnajem/shared";
import { Link } from "@/components/Link";
import { useLocale } from "@/components/LocaleProvider";
import { startCardPayment } from "@/app/actions-payments";
import { bilingual } from "@/lib/i18n";

/* pending-list · 6 — a linked parent pays a seat their child booked. Shown only when the API
   says the seat waits for a payment (so never while card payments are off). The amount and
   the deadline are the API's; the bank's page, the check and the refund are the student's own. */

const copy = bilingual({
  fr: {
    due: "À payer", until: (h: string) => `avant ${h}, sinon la place est libérée`,
    pay: (a: string) => `Payer ${a} TND par carte`, busy: "Ouverture de la page de paiement…",
    terms: "Lire les conditions", rules: "Annulation et remboursement",
    gone: "Le délai est dépassé : la place a été libérée. Ton enfant peut la réserver de nouveau.",
    paid: "Cette séance est déjà payée.", failed: "Le paiement n'a pas pu s'ouvrir. Rien n'a été débité : réessaie.",
  },
  ar: {
    due: "لازم يتخلّص", until: (h: string) => `قبل ${h}، وإلّا البلاصة تتحرّر`,
    pay: (a: string) => `خلّص \u2066${a}\u2069 د.ت بالكارطة`, busy: "قاعدين نحلّو في صفحة الخلاص…",
    terms: "اقرا الشروط", rules: "الإلغاء وترجيع الفلوس",
    gone: "الوقت وفى : البلاصة تحرّرت. ولدك ينجّم يحجزها من جديد.",
    paid: "الحصة هاذي مخلّصة.", failed: "صفحة الخلاص ما تحلّتش. حتى مبلغ ما تنحّى : عاود.",
  },
});

export function ChildPay({ toPay }: { toPay: { bookingId: string; amountTnd: string; until: string } }) {
  const { locale } = useLocale();
  const c = copy[locale];
  const [cgv, setCgv] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function pay() {
    setBusy(true); setErr(null);
    try {
      const r = await startCardPayment({ bookingId: toPay.bookingId, locale });
      if (r.ok) { window.location.assign(r.formUrl); return; }
      setErr(["expired", "not-payable", "too-late"].includes(r.error) ? c.gone : r.error === "already-paid" ? c.paid : c.failed);
    } catch { setErr(c.failed); }
    setBusy(false);
  }

  return (
    <div className="mt-2.5 grid gap-2 text-[13.5px]" data-e2e="child-pay">
      <p className="m-0"><b>{c.due}</b> · {c.until(tunisClock(toPay.until))}</p>
      <label className="flex items-center gap-2.5 min-h-11 cursor-pointer">
        <input type="checkbox" className="w-[18px] h-[18px] flex-none" checked={cgv} onChange={(e) => setCgv(e.target.checked)} data-e2e="child-pay-cgv" />
        <span>{CGV_ACCEPTANCE[locale]}</span>
      </label>
      <p className="m-0 flex flex-wrap gap-x-4 gap-y-1">
        <Link href="/terms" target="_blank" rel="noopener" className="linklike linklike-inline">{c.terms}</Link>
        <Link href="/aide#annulation" target="_blank" rel="noopener" className="linklike linklike-inline">{c.rules}</Link>
      </p>
      <button type="button" className="btn btn-primary btn-sm w-auto justify-self-start" disabled={!cgv || busy} aria-busy={busy} onClick={pay} data-e2e="child-pay-go">
        {busy ? c.busy : c.pay(toPay.amountTnd)}
      </button>
      {err && <p role="alert" className="m-0 font-semibold">{err}</p>}
    </div>
  );
}
