import { sql as raw, bookings, classes } from "@tnajem/db";

/* WHAT A SEAT GIVES (review 18 Dec).

   A live booking (not cancelled) used to open everything of its class: the room link,
   the replay, the whiteboard and quiz, the class materials. With card payments on, a
   priced seat is first HELD for its payment (status reserved, payment_due_at set,
   routes/bookings.ts) and only becomes the class once paid. A held seat still shows in
   the student's lists (they can pay it or cancel it) but opens nothing.

   With payments off, payment_due_at is never set, so this is exactly « not cancelled »,
   as before. */

type SeatRow = { status: string | null; paymentDueAt: Date | string | null };

/** Held for a card payment, not paid yet. */
export function awaitingCardPayment(b: SeatRow): boolean {
  return b.status === "reserved" && b.paymentDueAt != null;
}

/** The seat opens its class: live, and not waiting for its payment. */
export function seatOpensClass(b: SeatRow | null | undefined): boolean {
  return Boolean(b && b.status !== "cancelled" && !awaitingCardPayment(b));
}

/** pending-list · 7 — a seat that is not free: it has a price, or a monthly subscription
    covers it. Read it with SEAT_OPENS_CLASS (joined to `classes`). */
export const PAYING_SEAT = raw<boolean>`(not coalesce(${bookings.isFree}, false)
  and (${bookings.subscriptionId} is not null or coalesce(${bookings.priceTnd}, ${classes.priceTnd}, 0) > 0))`;

/** seatOpensClass() as a WHERE condition on `bookings`. */
export const SEAT_OPENS_CLASS = raw`(coalesce(${bookings.status}, 'reserved') <> 'cancelled'
  and not (${bookings.status} = 'reserved' and ${bookings.paymentDueAt} is not null))`;
