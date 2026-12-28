/* A TUTOR'S COUNTERS — pending-list · 4. What each number means, in one place:

   sessionsPaid / sessionsFree  classes that ended, not cancelled, with at least one student
                                booked; paid = at least one seat that was not free.
   booked / present / paying    different STUDENTS (not seats): with a live seat; present in
                                at least one class (attendance, tutor's correction first);
                                with a card payment kept.
   collected                    card payments for this tutor's seats, fiches and monthly
                                offers, less what was or must be refunded. Never the tutor's
                                own Tnajem plan.
   commission                   COMMISSION_PCT of what was kept.
   share                        collected − commission. owed = the share since the start,
                                less the payouts recorded as paid.
   months                       the Tnajem offer: the 3 free months plus the months paid;
                                left = months still ahead (a started month counts), null
                                when the offer has no end. */

export type TutorCounters = {
  sessionsPaid: number; sessionsFree: number;
  booked: number; present: number; paying: number;
  collectedTnd: number; commissionTnd: number; shareTnd: number;
  paidOutTnd: number; owedTnd: number;
  monthsUsed: number; monthsLeft: number | null;
};

const MONTH_MS = 30.4375 * 86_400_000;

export function offerMonths(input: { freeUntil: Date; planEndsAt: Date | null | undefined; planGranted: boolean; paidMonths: number; freeMonths: number; now?: number }): { used: number; left: number | null } {
  const now = input.now ?? Date.now();
  const total = input.freeMonths + input.paidMonths;
  if (input.planGranted && !input.planEndsAt) {
    const since = input.freeUntil.getTime() - input.freeMonths * MONTH_MS;
    return { used: Math.max(0, Math.floor((now - since) / MONTH_MS)), left: null };
  }
  const end = Math.max(input.freeUntil.getTime(), input.planGranted ? input.planEndsAt!.getTime() : 0);
  // 3 calendar months are up to 92 days: a hair over 3 average months is still 3.
  const left = Math.max(0, Math.ceil((end - now) / MONTH_MS - 0.1));
  return { used: Math.max(0, total - left), left };
}
