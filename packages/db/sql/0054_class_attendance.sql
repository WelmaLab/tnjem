-- pending-list · 3: who came to a class, when they entered and for how long, and the
-- tutor's correction. One row per person and class; the tutor has one too. Additive only.
CREATE TABLE IF NOT EXISTS "class_attendance" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "class_id" uuid NOT NULL REFERENCES "classes"("id") ON DELETE CASCADE,
  "profile_id" uuid NOT NULL REFERENCES "profiles"("id") ON DELETE CASCADE,
  "role" text NOT NULL,
  "joined_at" timestamp with time zone,
  "last_seen_at" timestamp with time zone,
  "seconds" integer NOT NULL DEFAULT 0,
  "tutor_status" text,
  "tutor_minutes" integer,
  "corrected_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "class_attendance_class_profile_uq" UNIQUE ("class_id", "profile_id"),
  CONSTRAINT "class_attendance_role_check" CHECK ("role" IN ('student','tutor')),
  CONSTRAINT "class_attendance_status_check" CHECK ("tutor_status" IS NULL OR "tutor_status" IN ('present','absent')),
  CONSTRAINT "class_attendance_minutes_check" CHECK ("tutor_minutes" IS NULL OR "tutor_minutes" BETWEEN 0 AND 1440)
);
CREATE INDEX IF NOT EXISTS "class_attendance_profile_id_idx" ON "class_attendance" ("profile_id");
