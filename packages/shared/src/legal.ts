/* ══════════════════════════════════════════════════════════════════════════════
   EVERY LEGAL VALUE, IN ONE FILE.

   Retention periods, grace periods, the age of majority, document versions and
   the wording people agree to. Each carries a `LEGAL-REVIEW:` marker saying where
   the value came from and what counsel has to decide. NONE of them was set by a
   lawyer: they are the values the product already published (in /privacy, /terms,
   or the code) on or before 15 Sept 2026, gathered here so that counsel changes
   ONE line and every enforcement point and every sentence that quotes it follows.

   `grep -rn "LEGAL-REVIEW" packages apps` lists every open legal question.

   Pure values only: this module is imported by client components (/privacy,
   /terms render these numbers) and must never import a Node builtin.
   ══════════════════════════════════════════════════════════════════════════════ */

/* ── Identity documents ──────────────────────────────────────────────────────── */

/** An identity document is deleted at most this many days after the verification
    decision, whether the tutor was accepted or refused.
    LEGAL-REVIEW: retention period for national ID scans. Published in /privacy §5
    since the 12 July 2026 draft (product team). Enforced by packages/db/src/retention.ts. */
export const ID_DOCUMENT_RETENTION_DAYS = 90;

/* ── Accounts ────────────────────────────────────────────────────────────────── */

/** Days between "supprimer mon compte" and the erasure; the request can be withdrawn.
    LEGAL-REVIEW: grace period. Product decision (Step 15), published in /privacy §3. */
export const DELETION_GRACE_DAYS = 30;

/** An account nobody has used for this long is erased, exactly as if its owner had
    asked. Measured from the last authenticated request.
    LEGAL-REVIEW: retention of an inactive account. Published in /privacy §5 ("jusqu'à
    3 ans après ta dernière activité") since 12 July 2026, and enforced from 15 Sept
    2026. No warning is sent before the erasure: whether one is required is open. */
export const INACTIVE_ACCOUNT_RETENTION_DAYS = 3 * 365;

/** When an account is erased, the messages it wrote are deleted — EXCEPT a message
    somebody reported, which is kept (without the author's identity) as evidence.
    LEGAL-REVIEW: lawful basis for keeping reported messages after erasure
    (safeguarding of minors vs. the right to erasure). Not decided. */
export const KEEP_REPORTED_MESSAGES_ON_ERASURE = true;

/* ── Minors and guardian consent ─────────────────────────────────────────────── */

/** Under this age, an account needs a guardian's consent. An unknown age counts as a minor.
    LEGAL-REVIEW: age threshold for parental consent under Loi organique 2004-63. */
export const MINOR_AGE_YEARS = 18;

/** LEGAL-REVIEW: the youngest student Tnajem accepts once ALLOW_MINORS is on
    (pending-list · 5, founder's rule: 13 and over; a parent's consent from 13 to 17). */
export const STUDENT_MIN_AGE_YEARS = 13;

/** The words a consent row records, and the policy version it was given under.
    LEGAL-REVIEW: wording of the guardian consent, and whether a consent given by a
    minor on a parent's behalf (self-attested today, not verified) is sufficient. */
export const CONSENT_TEXT = "Consentement du parent/tuteur pour un compte de moins de 18 ans (INPDP).";

/* ── Published documents ─────────────────────────────────────────────────────── */

/** LEGAL-REVIEW: version of /privacy. Both documents are drafts pending counsel; the
    banner on each page says so. A new version is recorded on the next consent.
    phase-a lane L6 (A19): 2026-09-15 → 2026-09-24, the Phase A rewrite (adult-only
    pilot, conversations that close, moderation, first name + initial, …), so a
    consent recorded from now on points at the text it was actually given under.
    espace prof v2 · auth (phase 2): 2026-09-24 → 2026-10-01 — passwords (an argon2id
    hash is stored; the lockout; the hash is erased with the account).
    espace prof v2 · pro (phase 7): 2026-10-01 → 2026-10-02 — §3 the e-mail address is
    also used for booking, reminder and review e-mails (and growth's followers digest
    and subscription reminder); §6 the e-mail provider receives those e-mails' content.
    live-fixes-1 · I, same day — the date stays 2026-10-02: §2/§3/§4/§9 disclose Cloudflare
    Web Analytics, which the CSP now lets run. The version is a date the page prints, so a
    second change on the same day cannot get a new one without printing a future date; and
    a version is only ever recorded with a guardian consent, and none is given while
    ALLOW_MINORS stays off (the adult-only pilot's default, A24).
    pending-list · 3: → 2026-12-28 — attendance (entry time, estimated duration). */
export const PRIVACY_POLICY_VERSION = "2026-12-28";

/** LEGAL-REVIEW: version of /terms, recorded against every account created under it
    (profiles.terms_version). Re-acceptance of a new version is not built.
    phase-a lane L6 (A19): 2026-09-15 → 2026-09-24, same reason as above.
    espace prof v2 · auth (phase 2): 2026-09-24 → 2026-10-01 — §3 signs in with a password or a code.
    live-fixes-3 · C: 2026-10-01 → 2026-10-04 — §5/§7 a cancellation within 15 min of booking is free. */
export const TERMS_VERSION = "2026-12-28"; // pending-list · 2: §7 says what happens when someone does not come

/** Consents are recorded against the privacy policy they were given under. */
export const CONSENT_POLICY_VERSION = PRIVACY_POLICY_VERSION;

/** LEGAL-REVIEW: the mailbox /privacy tells people to write to. It must exist. */
export const PRIVACY_CONTACT_EMAIL = "privacy@tnajem.com";

/* ── Sessions ────────────────────────────────────────────────────────────────── */

/** LEGAL-REVIEW (security values, described in /privacy §5): a session ends 30 days
    after login, or after 14 days without use, whichever comes first. */
export const SESSION_DAYS = 30;
export const SESSION_IDLE_DAYS = 14;

/* ── Cancellation (Terms §7) ─────────────────────────────────────────────────── */

/** LEGAL-REVIEW: commercial terms published in /terms §7. Nothing is charged while
    payments are off; the ledger records what WOULD be retained. */
export const CANCEL_FREE_WINDOW_HOURS = 48;
export const LATE_CANCEL_RETAINED_PCT = 0.4;

/** live-fixes-3 · C — THE GRACE AFTER BOOKING. A cancellation within this many minutes
    of the booking (bookings.created_at, server time) is free whatever the time to the
    class — UNLESS the class starts in less than CANCEL_GRACE_MIN_LEAD_MINUTES at the
    moment of cancelling. Both boundaries are inclusive, like the 48 h one.
    LEGAL-REVIEW: commercial terms published in /terms §7 (and §5 for the free first
    session) from TERMS_VERSION 2026-10-04. Founder decision of 4 Oct 2026, after a
    student cancelled 30 s after booking and 40 % was recorded. */
export const CANCEL_GRACE_MINUTES = 15;
export const CANCEL_GRACE_MIN_LEAD_MINUTES = 15;

/* ── Card payment (ClicToPay, TEST sandbox; payments stay OFF in production) ──── */

/** The box a student ticks before « Payer par carte »; the checkout links it to /terms.
    LEGAL-REVIEW: /terms does not yet contain conditions générales de vente for paid
    seats (price, payment by card, the 15-minute hold, the refund of a cancelled paid
    seat under §7). Counsel writes them, and TERMS_VERSION moves, before payments are
    switched on in production. The Arabic wording also needs review. */
export const CGV_ACCEPTANCE = {
  fr: "J'accepte les conditions générales de vente",
  ar: "نقبل الشروط العامة للبيع",
} as const;

/* ── Décret n° 2015-1619 (private tutoring by serving public-school teachers) ─── */

/** What a tutor declares before their application can be submitted, and its version.
    LEGAL-REVIEW: wording, and whether a declaration plus an admin check is enough to
    meet the obligation never to feature an identifiable serving public-school teacher. */
export const PUBLIC_TEACHER_DECLARATION_VERSION = "2026-09-15";
export const PUBLIC_TEACHER_DECLARATION = {
  fr: "Je déclare ne pas exercer comme enseignant·e dans un établissement d'enseignement public.",
  ar: "نصرّح إنّي ما نخدمش كأستاذ في مؤسسة تعليم عمومية.",
} as const;

/* ── Company identity (december-sprint · D15) ─────────────────────────────── */

/* Empty until the founder gives them. Every surface that shows them (the footer,
   the home page's « Qui sommes-nous ») HIDES an empty value — never a placeholder.
   /terms and /privacy keep their own bracketed placeholders: their sentences are
   counsel's to change (R6), so these values are not wired into them. */

/** LEGAL-REVIEW: the company's registered name (dénomination sociale). */
export const COMPANY_NAME = "";
/** LEGAL-REVIEW: the legal form (SUARL, SARL, …). */
export const LEGAL_FORM = "";
/** LEGAL-REVIEW: the registered office address (siège social). */
export const ADDRESS = "";
/** LEGAL-REVIEW: the tax identification number (matricule fiscal). */
export const MATRICULE_FISCAL = "";
/** LEGAL-REVIEW: the national business register number (RNE). */
export const RNE = "";
/** LEGAL-REVIEW: the INPDP declaration or authorisation number. */
export const INPDP_NUMBER = "";

/* ── Centre leads (december-sprint · D13, gate 9) ───────────────────────────── */

/** The sentence under the centre lead form.
    LEGAL-REVIEW: whether this is enough as the basis for calling a lead back
    (consent vs legitimate interest), and whether /privacy must list this form. */
export const CENTRE_LEAD_CONSENT_TEXT = {
  fr: "En envoyant ce formulaire, vous acceptez d'être recontacté par Tnajem.",
  ar: "كي تبعث الفورمولار هذا، توافق إنّ Tnajem تتّصل بيك.",
} as const;

/** LEGAL-REVIEW: how long a centre lead (a name and a phone number, table
    centre_leads) is kept. NOT DECIDED and NOT ENFORCED: no purge is built yet
    (founder decision at the december gate). Until counsel sets a period, leads
    are kept until an admin deletes them by hand. */
export const CENTRE_LEAD_RETENTION_DAYS: number | null = null;
