import { and, eq, inArray, sql as raw, centreMaterials, centreMembers, centres, materials } from "@tnajem/db";
import { centreSpaceEnabled } from "@tnajem/shared";
import { db } from "../db";

/* pending-list · 9 — what belonging to a centre opens, and only while its pack runs. */

export const PACK_RUNS = raw`(${centres.packCode} is not null and ${centres.packUntil} > now())`;

/** The documents shared with the centres this account is an active member of. A share only
    counts while the teacher who made it is still an active teacher there. */
export async function centreMaterialIds(uid: string, tutorIds: string[] | null): Promise<string[]> {
  if (!centreSpaceEnabled()) return [];
  const rows = await db.select({ id: centreMaterials.materialId })
    .from(centreMembers)
    .innerJoin(centres, eq(centres.id, centreMembers.centreId))
    .innerJoin(centreMaterials, eq(centreMaterials.centreId, centres.id))
    .innerJoin(materials, eq(materials.id, centreMaterials.materialId))
    .where(and(
      eq(centreMembers.profileId, uid), eq(centreMembers.status, "active"), PACK_RUNS, TEACHES(raw`${materials.tutorId}`),
      tutorIds ? inArray(materials.tutorId, tutorIds) : undefined,
    ));
  return rows.map((r) => r.id);
}

/** The tutor in `tutorId` is an active teacher of the `centres` row of the query. */
export const TEACHES = (tutorId: ReturnType<typeof raw>) => raw`exists (select 1 from centre_members tm join tutors tt on tt.profile_id = tm.profile_id
  where tm.centre_id = ${centres.id} and tm.role = 'teacher' and tm.status = 'active' and tt.id = ${tutorId})`;
