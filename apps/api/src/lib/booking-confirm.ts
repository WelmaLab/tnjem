import { notify } from "@tnajem/db";
import { publicDisplayName, publicTutorName } from "@tnajem/shared";
import { db } from "../db";
import { dispatchMail, mailBookingConfirmedFor } from "./booking-mail";

/* WHAT A CONFIRMED BOOKING SENDS — once, after the commit.

   Moved out of routes/bookings.ts unchanged (ClicToPay step 3) because it now has
   two callers: POST /bookings, for every seat that costs nothing to confirm (and
   for every seat while payments are off), and the payment settlement, for a PRICED
   seat with card payments on — confirmed only when the bank says it is paid
   (decision 15 Dec, Q2). One function, so the two cannot drift. */

/* VULN-002: the tutor's notification about one (student, class) pair is updated in
   place rather than duplicated while events keep coming less than an hour apart. */
export const TUTOR_NOTIFY_COLLAPSE_MS = 60 * 60_000;
export const tutorNotifyCollapse = (classId: string, studentId: string) => ({
  key: `booking:${classId}:${studentId}`,
  withinMs: TUTOR_NOTIFY_COLLAPSE_MS,
});

export type ConfirmedSeat = {
  cls: { id: string; title: string; scheduledAt: Date | string };
  tutor: { fullName: string | null; profileId: string | null } | null | undefined;
  student: { id: string; fullName: string | null };
};

/** In-app + SMS to the student, in-app to the tutor, the confirmation emails (+ .ics). Never throws. */
export async function confirmBookingSideEffects({ cls, tutor, student }: ConfirmedSeat): Promise<void> {
  /* Notifications AFTER the commit. notify() never throws, and it does SMS I/O:
     running it inside the transaction would hold the seat lock open across a
     network round-trip, pinning one of the pool's connections. */
  const at = new Date(cls.scheduledAt).toISOString(); // rendered in Tunis time, in the reader's language
  await notify(db, student.id, {
    key: "bookingConfirmed",
    params: { classTitle: cls.title, at, who: publicTutorName(tutor?.fullName) }, // phase-a lane L2 (A23): "Mohamed B."
    href: `/class/${cls.id}`,
    // Names the tutor: rewritten if that account is ever erased.
    aboutProfileId: tutor?.profileId ?? null,
    sms: true,
  });
  if (tutor?.profileId) {
    await notify(db, tutor.profileId, {
      /* First name only, like every other place a counterparty is named (Step 8),
         and aboutProfileId so an erasure can rewrite it. */
      key: "bookingNew",
      params: { classTitle: cls.title, at, who: publicDisplayName(student.fullName) },
      href: "/dashboard",
      aboutProfileId: student.id,
      collapse: tutorNotifyCollapse(cls.id, student.id), // VULN-002: one row per (student, class), not one per event
    });
  }
  // espace prof v2 · pro (P7): the confirmation emails (+ .ics) to both sides — after the commit, not awaited.
  dispatchMail("booking-confirmed", () => mailBookingConfirmedFor(cls.id, student.id));
}
