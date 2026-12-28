import { and, eq, inArray, isNotNull, bookings, classes, packs, payments, tutors } from "@tnajem/db";
import { db } from "../db";
import { centreMaterialIds } from "./centre-access"; // pending-list · 9
import { PAYING_SEAT, SEAT_OPENS_CLASS } from "./seat-access";

/* WHO MAY OPEN A MATERIAL — THE ONE RULE (student-space-v1 · pages, contract C6).

   It lived inside routes/materials.ts as canRead(), used by the file endpoint and
   the storefront list. « Mes fiches », its counts and the fiches of a class detail
   now list materials too, and a list that decides on its own is a list that
   eventually shows a fiche the file endpoint then refuses (or hides one it would
   serve). So the decision is HERE, once, and every caller asks it:

     GET /materials/:id/file          canRead(material, uid)
     GET /tutors/:slug/materials      canRead(material, uid)
     GET /student/fiches (+ counts,   materialAccessContext(uid) once, then
         Accueil, Mes profs, a class)   canReadWith(material, ctx) per row

   canRead() IS canReadWith() over a context loaded for that one material: the two
   paths cannot disagree, because there is only one predicate.

     removed   nobody (an upheld takedown or a tutor's « Retirer »)
     public    anyone, signed in or not
     students  the tutor, plus a student with a LIVE booking (not a cancelled one)
               on one of their classes — on THAT class when the material is
               attached to one (« Élèves de cette séance »), on any of their
               classes when it is not (« Tous mes élèves »)
     paying    the same, on seats that are NOT free: a priced seat (once card payments are
               on, a paid one: lib/seat-access.ts) or one covered by a monthly subscription
     private   the tutor alone
     (centre)  a fiche its teacher shared with a centre: that centre's members, while its pack
               runs and the centre space is on (lib/centre-access.ts), whatever the visibility
     (paid)    a fiche the student bought by card: its file, whatever the visibility

   Cancelled bookings do not count — giving up the seat gives up the materials with
   it, which is the same rule messaging follows. */

export type MaterialAccessRow = {
  /** The material's own id: a fiche bought by card opens its file (pending-list · 1). */
  id?: string;
  tutorId: string;
  visibility: string;
  classId?: string | null;
  removedAt?: Date | string | null;
};

/** What the rule needs to know about the viewer. Load it with materialAccessContext(). */
export type MaterialAccessContext = {
  uid: string | null;
  /** tutors.id rows the viewer owns. */
  ownTutorIds: ReadonlySet<string>;
  /** `<tutorId>:<classId>` of every class the viewer holds a live (not cancelled) booking on —
      keyed with the tutor too, so a material only ever counts a class of its OWN tutor. */
  liveClassKeys: ReadonlySet<string>;
  /** pending-list · 1: files of the fiches this student paid for. */
  boughtMaterialIds?: ReadonlySet<string>;
  /** pending-list · 9: shared with a centre this account belongs to. */
  centreMaterialIds?: ReadonlySet<string>;
  /** …and the tutors they come from. */
  boughtTutorIds?: ReadonlySet<string>;
  /** The tutors of those classes. */
  liveTutorIds: ReadonlySet<string>;
  /** pending-list · 7: the same two, counting only the seats that are not free. */
  payingClassKeys?: ReadonlySet<string>;
  payingTutorIds?: ReadonlySet<string>;
};

/** THE RULE. Pure: everything it needs is in `ctx`. */
export function canReadWith(m: MaterialAccessRow, ctx: MaterialAccessContext): boolean {
  if (m.removedAt) return false;
  if (m.visibility === "public") return true;
  if (!ctx.uid) return false;
  if (ctx.ownTutorIds.has(m.tutorId)) return true; // the owner, whatever the visibility
  if (m.id && ctx.boughtMaterialIds?.has(m.id)) return true; // paid for: whatever the visibility became since
  if (m.id && ctx.centreMaterialIds?.has(m.id)) return true;
  if (m.visibility === "paying") return Boolean(m.classId ? ctx.payingClassKeys?.has(`${m.tutorId}:${m.classId}`) : ctx.payingTutorIds?.has(m.tutorId));
  if (m.visibility !== "students") return false; // private
  return m.classId ? ctx.liveClassKeys.has(`${m.tutorId}:${m.classId}`) : ctx.liveTutorIds.has(m.tutorId);
}

/** The viewer's side of the rule, read once. `tutorIds` narrows the reads to those
    tutors (the file endpoint asks about one material; a list asks about many). */
export async function materialAccessContext(uid: string | null, tutorIds?: readonly string[]): Promise<MaterialAccessContext> {
  const empty: MaterialAccessContext = { uid, ownTutorIds: new Set(), liveClassKeys: new Set(), liveTutorIds: new Set() };
  if (!uid) return empty;
  if (tutorIds && tutorIds.length === 0) return empty;
  const scope = tutorIds ? [...new Set(tutorIds)] : null;

  const [own, live, bought, centre] = await Promise.all([
    db
      .select({ id: tutors.id })
      .from(tutors)
      .where(and(eq(tutors.profileId, uid), scope ? inArray(tutors.id, scope) : undefined)),
    db
      .select({ classId: bookings.classId, tutorId: classes.tutorId, paying: PAYING_SEAT })
      .from(bookings)
      .innerJoin(classes, eq(bookings.classId, classes.id))
      .where(
        and(
          eq(bookings.studentId, uid),
          SEAT_OPENS_CLASS, // review 18 Dec: a seat held for its card payment opens no material

          scope ? inArray(classes.tutorId, scope) : undefined,
        ),
      )
      .limit(2000),
    boughtMaterialIds(uid, scope),
    centreMaterialIds(uid, scope),
  ]);
  const paying = live.filter((r) => r.paying);
  return {
    uid,
    payingClassKeys: new Set(paying.map((r) => `${r.tutorId}:${r.classId}`)),
    payingTutorIds: new Set(paying.map((r) => r.tutorId)),
    ownTutorIds: new Set(own.map((r) => r.id)),
    liveClassKeys: new Set(live.map((r) => `${r.tutorId}:${r.classId}`)),
    liveTutorIds: new Set(live.map((r) => r.tutorId)),
    boughtMaterialIds: new Set(bought.map((r) => r.id)),
    centreMaterialIds: new Set(centre),
    boughtTutorIds: new Set(bought.map((r) => r.tutorId)),
  };
}

/** Files of the fiches paid by card and not refunded. */
async function boughtMaterialIds(uid: string, scope: string[] | null): Promise<{ id: string; tutorId: string }[]> {
  const rows = await db
    .select({ id: packs.materialId, tutorId: packs.tutorId })
    .from(payments)
    .innerJoin(packs, eq(packs.id, payments.packId))
    .where(and(
      eq(payments.kind, "pack"), eq(payments.beneficiaryId, uid), eq(payments.status, "paid"), eq(payments.refundNeeded, false),
      isNotNull(packs.materialId), scope ? inArray(packs.tutorId, scope) : undefined,
    ));
  return rows.map((r) => ({ id: r.id as string, tutorId: r.tutorId }));
}

/** May `uid` (null = signed out) open this material? The file endpoint's question. */
export async function canRead(m: MaterialAccessRow, uid: string | null): Promise<boolean> {
  // Public needs no read at all, exactly as before.
  if (!m.removedAt && m.visibility === "public") return true;
  return canReadWith(m, await materialAccessContext(uid, [m.tutorId]));
}

/** pending-list · 1: is this the file of a fiche a student paid for (and was not refunded)? */
export async function materialIsSold(materialId: string): Promise<boolean> {
  const [p] = await db
    .select({ id: payments.id })
    .from(payments)
    .innerJoin(packs, eq(packs.id, payments.packId))
    .where(and(eq(packs.materialId, materialId), eq(payments.status, "paid"), eq(payments.refundNeeded, false)))
    .limit(1);
  return Boolean(p);
}
