import { objectStore } from "@tnajem/db/storage";
import { sql } from "./fx";
export * from "./fx";

/** A small PDF of this tutor, really in the object store. */
export async function objectSeed(tutorId: string, visibility: string, classId: string | null): Promise<string> {
  const key = `materials/${tutorId}/${visibility}-${classId ? "c" : "l"}-${Date.now()}.pdf`;
  const bytes = Buffer.from("%PDF-1.4\n%%EOF\n");
  await objectStore().put(key, bytes);
  const [r] = await sql<{ id: string }[]>`
    insert into materials (tutor_id, class_id, kind, visibility, title, storage_path, file_name, mime, size_bytes)
    values (${tutorId}, ${classId}, 'file', ${visibility}, ${`Doc ${visibility}`}, ${key}, 'd.pdf', 'application/pdf', ${bytes.length}) returning id`;
  return r.id;
}
