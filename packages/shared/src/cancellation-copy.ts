import {
  CANCEL_FREE_WINDOW_HOURS as H, CANCEL_GRACE_MINUTES as G, CANCEL_GRACE_MIN_LEAD_MINUTES as GL, LATE_CANCEL_RETAINED_PCT,
} from "./legal";
import { NO_SHOW_REPORT_DAYS as D } from "./cancellation";

/* THE CANCELLATION RULE, IN WORDS — pending-list · 2. One text for the checkout, the
   help page and Terms §7, every number read from ./legal, so the three cannot differ.
   `payments` = is card payment on: off, nothing is ever said to be taken or refunded. */

const PCT = Math.round(LATE_CANCEL_RETAINED_PCT * 100);

export type CancellationRules = { early: string; late: string; studentNoShow: string; tutorNoShow: string };

export function cancellationRules(locale: "fr" | "ar", payments: boolean): CancellationRules {
  if (locale === "ar") {
    return {
      early: `الإلغاء مجاني حتى ${H} ساعة قبل الحصة، من « حصصي »، وديما في الـ${G} دقيقة اللي بعد الحجز (إلّا كان الحصة تبدا في أقل من ${GL} دقيقة)${payments ? " : المبلغ يترجعلك الكل" : ""}.`,
      late: payments
        ? `من بعد تنجّم برك تلغي — وقتها \u2066${PCT} %\u2069 من ثمن البلاصة يتخلّى للأستاذ والباقي يترجعلك.`
        : `من بعد تنجّم برك تلغي — وقتها \u2066${PCT} %\u2069 من ثمن البلاصة يتسجّل كمستحق للأستاذ، وما يتخصم حتى مليم في فترة التجربة.`,
      studentNoShow: payments
        ? "كان ما تلغيش وما تجيش، ثمن البلاصة ما يترجعش."
        : "كان ما تلغيش وما تجيش، البلاصة تتحسب مستعملة، وما يتخصم حتى مليم في فترة التجربة.",
      tutorNoShow: `كان الأستاذ لغى الحصة ولا ما جاش، ما عليك والو${payments ? " والمبلغ يترجعلك الكل" : ""}. كان ما جاش، أعلمنا من « حصصي » في ${D} أيّام.`,
    };
  }
  return {
    early: `Annulation gratuite jusqu'à ${H} h avant la séance, depuis « Mes cours », et toujours dans les ${G} min qui suivent ta réservation (sauf à moins de ${GL} min du début)${payments ? " : tu es remboursé(e) en totalité" : ""}.`,
    late: payments
      ? `Plus tard, tu peux encore annuler — ${PCT} % du prix de la place est alors retenu pour le prof et le reste t'est remboursé.`
      : `Plus tard, tu peux encore annuler — ${PCT} % du prix de la place est alors noté comme retenu pour le prof, et rien n'est prélevé pendant le pilote.`,
    studentNoShow: payments
      ? "Si tu ne viens pas sans annuler, le prix de la place n'est pas remboursé."
      : "Si tu ne viens pas sans annuler, la place compte comme utilisée, et rien n'est prélevé pendant le pilote.",
    tutorNoShow: `Si le prof annule ou ne vient pas, tu ne dois rien${payments ? " et tu es remboursé(e) en totalité" : ""}. S'il n'est pas venu, signale-le depuis « Mes cours » dans les ${D} jours.`,
  };
}
