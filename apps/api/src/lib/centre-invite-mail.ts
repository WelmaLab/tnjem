import { mailEnabled, sendMail } from "@tnajem/shared/mail";
import { logEvent } from "@tnajem/shared/observability";
import { siteUrl } from "@tnajem/shared/unsubscribe";
import type { CentreRole } from "@tnajem/shared";

/* pending-list · 9 — the e-mail an invitation sends. In both languages: we do not know the
   reader's. The link carries no token: only the account with THIS address can accept.
   Fire-and-forget, like centre-lead-mail.ts: the invitation is the row, not the mail. */

type Deliver = (to: string, subject: string, text: string) => Promise<boolean>;
let testDelivery: Deliver | null = null;
export const setCentreInviteMailForTests = (fn: Deliver | null): void => { testDelivery = fn; };

const oneLine = (s: string) => s.replace(/[\r\n\t]+/g, " ").trim();
const FR: Record<CentreRole, string> = { manager: "comme responsable", teacher: "comme prof", student: "comme élève" };
const AR: Record<CentreRole, string> = { manager: "كمسؤول", teacher: "كأستاذ", student: "كتلميذ" };

export function centreInviteText(centreName: string, role: CentreRole): { subject: string; text: string } {
  const name = oneLine(centreName);
  return {
    subject: `${name} t'invite sur Tnajem`.slice(0, 180),
    text: [
      `Le centre « ${name} » t'invite sur Tnajem ${FR[role]}.`,
      "Connecte-toi (ou crée ton compte) avec cette adresse email pour accepter ou refuser :",
      `${siteUrl()}/fr/espace-centre`,
      "Tu ne connais pas ce centre ? Ignore ce message : rien ne se passe sans ton accord.",
      "", "—", "",
      `المركز « ${name} » يدعيك في Tnajem ${AR[role]}.`,
      "ادخل (ولا اعمل حساب) بالإيميل هذا باش تقبل ولا ترفض:",
      `${siteUrl()}/ar/espace-centre`,
      "ما تعرفش المركز هذا ؟ انسى الميساج: ما يصير شي بلا موافقتك.",
    ].join("\n"),
  };
}

const inflight = new Set<Promise<void>>();
export function sendCentreInvites(centreId: string, centreName: string, role: CentreRole, emails: string[]): void {
  const { subject, text } = centreInviteText(centreName, role);
  const p = (async () => {
    for (const to of emails) {
      try {
        const ok = await (testDelivery ?? sendMail)(to, subject, text);
        if (!ok && (testDelivery || mailEnabled())) logEvent("warn", "centre_invite_mail_failed", { centre: centreId });
      } catch (e) {
        logEvent("error", "centre_invite_mail_failed", { centre: centreId, detail: (e as { code?: string }).code ?? (e as Error).name });
      }
    }
  })();
  inflight.add(p);
  void p.finally(() => inflight.delete(p));
}
export async function settleCentreInvites(): Promise<void> {
  while (inflight.size) await Promise.allSettled([...inflight]);
}
