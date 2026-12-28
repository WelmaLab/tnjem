"use client";
import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { CGV_ACCEPTANCE, formatNumericDate, publicTutorName } from "@tnajem/shared";
import type { ProductQuote } from "@tnajem/shared/card-payment";
import { Link } from "@/components/Link";
import { useLocale } from "@/components/LocaleProvider";
import { Spinner } from "@/components/ui";
import { UserText } from "@/components/UserText";
import { getProductQuote, startProductPayment, type ProductAsk } from "@/app/actions-payments";
import { bilingual } from "@/lib/i18n";

/* pending-list · 1 — the order page of a fiche, a monthly offer or a tutor's plan.
   Everything shown is the API's answer; « Payer » sends no amount. */

const copy = bilingual({
  fr: {
    title: "Ta commande",
    kinds: { pack: "Fiche", monthly: "Abonnement mensuel", plan: "Ton offre Tnajem" } as Record<string, string>,
    with: "avec",
    amount: "À payer maintenant",
    month: "Un mois",
    year: "Un an",
    dates: (a: string, b: string) => `Du ${a} au ${b}. Sans renouvellement automatique.`,
    packLine: "Le fichier s'ouvre dans « Mes fiches » dès que la banque confirme le paiement.",
    note: "Paiement par carte bancaire, sur la page sécurisée de la banque. Tnajem ne voit jamais le numéro de ta carte.",
    terms: "Lire les conditions",
    pay: "Payer par carte",
    paying: "On ouvre la page de paiement…",
    back: "Retour",
    signIn: "Se connecter",
    errors: {
      "not-authenticated": "Connecte-toi pour payer.",
      "already-paid": "Tu as déjà payé cette fiche : elle est dans « Mes fiches ».",
      "plan-running": "Une autre offre est encore en cours. Tu pourras en changer quand elle sera terminée.",
      "students-only": "Seul un compte élève peut payer ici.",
      "own-item": "C'est ta propre fiche.",
      "not-a-tutor": "Seul un compte prof peut payer une offre Tnajem.",
      "adults-only": "Le pilote est réservé aux 18 ans et plus : ce compte ne peut pas payer pour l'instant.",
      "too-young": "Tnajem est ouvert à partir de 13 ans : ce compte ne peut pas continuer pour l'instant.",
      "needs-consent": "Il manque l'accord de ton parent ou tuteur.",
      "too-many-requests": "Trop d'essais d'un coup. Attends une minute, puis réessaie.",
      busy: "La page de paiement est déjà en train de s'ouvrir. Réessaie dans un instant.",
    } as Record<string, string>,
    unavailable: "Ce n'est plus disponible.",
    failed: "Le paiement n'a pas pu démarrer. Rien n'a été débité : réessaie dans un instant.",
  },
  ar: {
    title: "الطلبية متاعك",
    kinds: { pack: "ملف", monthly: "اشتراك شهري", plan: "العرض متاعك في Tnajem" } as Record<string, string>,
    with: "مع",
    amount: "اللي تخلّصو توّا",
    month: "شهر",
    year: "عام",
    dates: (a: string, b: string) => `من ⁦${a}⁩ حتى لـ ⁦${b}⁩. ما يتجدّدش وحدو.`,
    packLine: "الملف يتحلّ في « ملفاتي » كيف البنك يأكّد الخلاص.",
    note: "الخلاص بالكارطة البنكية، في الصفحة المؤمّنة متاع البنك. Tnajem عمرو ما يشوف نومرو الكارطة متاعك.",
    terms: "اقرا الشروط",
    pay: "خلّص بالكارطة",
    paying: "قاعدين نحلّو صفحة الخلاص…",
    back: "ارجع",
    signIn: "تسجيل الدخول",
    errors: {
      "not-authenticated": "ادخل للحساب متاعك باش تخلّص.",
      "already-paid": "خلّصت الملف هذا من قبل : تلقاه في « ملفاتي ».",
      "plan-running": "عندك عرض آخر مازال ماشي. تنجّم تبدّلو كيف يوفى.",
      "students-only": "كان حساب تلميذ ينجّم يخلّص هوني.",
      "own-item": "هذا الملف متاعك إنت.",
      "not-a-tutor": "كان حساب أستاذ ينجّم يخلّص عرض Tnajem.",
      "adults-only": "فترة التجربة كان للي عندهم 18 سنة ولا أكثر : الحساب هذا ما ينجّمش يخلّص توّا.",
      "too-young": "Tnajem مفتوح من 13 سنة لفوق : الحساب هذا ما ينجّمش يكمّل توّا.",
      "needs-consent": "لازم موافقة وليّك.",
      "too-many-requests": "برشا محاولات في مرّة. استنّى دقيقة وعاود.",
      busy: "صفحة الخلاص قاعدة تتحلّ. عاود بعد لحظة.",
    } as Record<string, string>,
    unavailable: "ما عادش موجود.",
    failed: "الخلاص ما بداش. حتى مبلغ ما تنحّى : عاود بعد لحظة.",
  },
});

export function OrderInner({ ask }: { ask: ProductAsk }) {
  const { locale } = useLocale();
  const c = copy[locale];
  const pathname = usePathname();
  const search = useSearchParams();
  const [quote, setQuote] = useState<ProductQuote | null | undefined>(undefined);
  const [err, setErr] = useState<string | null>(null);
  const [cgv, setCgv] = useState(false);
  const [busy, setBusy] = useState(false);

  const key = JSON.stringify(ask);
  useEffect(() => {
    getProductQuote(JSON.parse(key) as ProductAsk)
      .then((r) => {
        setQuote(r.ok ? r.quote : null);
        setErr(r.ok ? null : r.error);
      })
      .catch(() => { setQuote(null); setErr("failed"); });
  }, [key]);

  async function pay() {
    setErr(null);
    setBusy(true);
    try {
      const r = await startProductPayment({ ...ask, locale });
      if (r.ok) { window.location.assign(r.formUrl); return; }
      setErr(["provider-refused", "provider-unreachable", "not-configured"].includes(r.error) ? "failed" : r.error);
    } catch { setErr("failed"); }
    setBusy(false);
  }

  const message = err === null ? null : c.errors[err] ?? (err === "failed" ? c.failed : c.unavailable);
  const back = quote?.tutorSlug ? `/${quote.tutorSlug}` : ask.kind === "plan" ? "/dashboard/plan" : "/student";
  const here = `${pathname}?${search.toString()}`;

  return (
    <div className="ord" data-e2e="order-page">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <h1 className="web-h2">{c.title}</h1>
      {quote === undefined && <div className="ord-wait"><Spinner /></div>}
      {quote && (
        <div className="u-card u-card-pad">
          <span className="tag tag-neutral">{c.kinds[quote.kind]}</span>
          <UserText as="h2" className="ord-name">{quote.title}</UserText>
          {quote.tutorName && <p className="ord-line">{c.with} <UserText>{publicTutorName(quote.tutorName)}</UserText></p>}
          {quote.kind === "pack" && <p className="ord-line">{c.packLine}</p>}
          {quote.startsAt && quote.endsAt && (
            <p className="ord-line">{quote.period === "year" ? c.year : c.month}. {c.dates(formatNumericDate(quote.startsAt), formatNumericDate(quote.endsAt))}</p>
          )}
          <div className="ord-pay"><span>{c.amount}</span><b data-e2e="order-amount">{quote.amountTnd} {locale === "ar" ? "د.ت" : "TND"}</b></div>
          <p className="ord-line">{c.note}</p>
          <div className="ord-cgv">
            <label>
              <input type="checkbox" checked={cgv} onChange={(e) => setCgv(e.target.checked)} data-e2e="order-cgv" />
              <span>{CGV_ACCEPTANCE[locale]}</span>
            </label>
            <Link href="/terms" target="_blank" rel="noopener">{c.terms}</Link>
          </div>
          <button type="button" className="btn btn-primary" onClick={pay} disabled={!cgv || busy} aria-busy={busy} data-e2e="order-pay">
            {busy ? c.paying : c.pay}
          </button>
        </div>
      )}
      {message && (
        <div className="ord-alert" role="alert" data-e2e="order-error">
          {message}{" "}
          {err === "not-authenticated" && <Link href={`/auth?next=${encodeURIComponent(here)}`}>{c.signIn}</Link>}
        </div>
      )}
      <Link href={back} className="ord-back">{c.back}</Link>
    </div>
  );
}

const CSS = `
  .ord{display:grid;gap:14px;max-width:560px;margin-inline:auto}
  .ord-wait{display:grid;place-items:center;min-height:180px}
  .ord .u-card{gap:12px;align-items:stretch}
  .ord .tag{justify-self:start;align-self:flex-start}
  .ord-name{font-size:18px;font-weight:700;line-height:1.35;overflow-wrap:anywhere}
  .ord-line{font-size:13.5px;color:var(--ink2);line-height:1.6}
  .ord-pay{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;
    border-block:1px solid var(--line);padding-block:12px;font-size:14px;color:var(--ink2);font-weight:600}
  .ord-pay b{font-family:var(--fn);font-variant-numeric:tabular-nums;font-size:26px;color:var(--ink);white-space:nowrap}
  .ord-cgv{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 12px;font-size:13.5px;line-height:1.5}
  .ord-cgv label{display:flex;gap:9px;align-items:flex-start;cursor:pointer;min-height:44px;align-items:center}
  .ord-cgv input{width:18px;height:18px;flex:none}
  .ord-cgv a,.ord-alert a,.ord-back{color:var(--blue700);font-weight:700;text-decoration:underline}
  .ord-alert{background:var(--rose50);border:1px solid var(--rose300);color:var(--rose700);border-radius:12px;padding:12px 14px;font-size:13.5px;line-height:1.55}
  .ord-back{font-size:13.5px;justify-self:start;min-height:44px;display:inline-flex;align-items:center}
`;
