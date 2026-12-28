-- pending-list · 2: « Le prof n'est pas venu ». A student who held a seat reports it, an
-- admin confirms or refuses. One report per student and class. Additive only.
CREATE TABLE IF NOT EXISTS "no_show_reports" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "class_id" uuid NOT NULL REFERENCES "classes"("id") ON DELETE CASCADE,
  "student_id" uuid NOT NULL REFERENCES "profiles"("id") ON DELETE CASCADE,
  "status" text NOT NULL DEFAULT 'open',
  "decided_at" timestamp with time zone,
  "decided_by" uuid REFERENCES "profiles"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "no_show_reports_status_check" CHECK ("status" IN ('open','confirmed','rejected'))
);
CREATE UNIQUE INDEX IF NOT EXISTS "no_show_reports_class_student_uq" ON "no_show_reports" ("class_id", "student_id");
CREATE INDEX IF NOT EXISTS "no_show_reports_class_id_idx" ON "no_show_reports" ("class_id");
CREATE INDEX IF NOT EXISTS "no_show_reports_open_idx" ON "no_show_reports" ("created_at") WHERE "status" = 'open';
