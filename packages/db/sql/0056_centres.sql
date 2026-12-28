-- pending-list · 9: the centre space (behind CENTRE_SPACE_ENABLED, off). Additive only.
CREATE TABLE IF NOT EXISTS "centres" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name" text NOT NULL,
  "city" text NOT NULL,
  "pack_code" text,
  "pack_from" timestamp with time zone,
  "pack_until" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "centres_pack_check" CHECK ("pack_code" IS NULL OR "pack_code" IN ('stage','fondateur','academie'))
);

-- One row per person asked into a centre. profile_id stays empty until that person accepts.
CREATE TABLE IF NOT EXISTS "centre_members" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "centre_id" uuid NOT NULL REFERENCES "centres"("id") ON DELETE CASCADE,
  "role" text NOT NULL,
  "email" text NOT NULL,
  "profile_id" uuid REFERENCES "profiles"("id") ON DELETE CASCADE,
  "status" text NOT NULL DEFAULT 'invited',
  "invited_at" timestamp with time zone NOT NULL DEFAULT now(),
  "answered_at" timestamp with time zone,
  CONSTRAINT "centre_members_uq" UNIQUE ("centre_id", "email", "role"),
  CONSTRAINT "centre_members_role_check" CHECK ("role" IN ('manager','teacher','student')),
  CONSTRAINT "centre_members_status_check" CHECK ("status" IN ('invited','active','declined','removed')),
  CONSTRAINT "centre_members_active_check" CHECK ("status" <> 'active' OR "profile_id" IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS "centre_members_profile_id_idx" ON "centre_members" ("profile_id");
CREATE INDEX IF NOT EXISTS "centre_members_email_idx" ON "centre_members" ("email");

-- The classes a teacher gives for a centre: one centre at most per class.
CREATE TABLE IF NOT EXISTS "centre_classes" (
  "class_id" uuid PRIMARY KEY REFERENCES "classes"("id") ON DELETE CASCADE,
  "centre_id" uuid NOT NULL REFERENCES "centres"("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "centre_classes_centre_id_idx" ON "centre_classes" ("centre_id");

-- The documents a teacher shares with a centre.
CREATE TABLE IF NOT EXISTS "centre_materials" (
  "centre_id" uuid NOT NULL REFERENCES "centres"("id") ON DELETE CASCADE,
  "material_id" uuid NOT NULL REFERENCES "materials"("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "centre_materials_pk" PRIMARY KEY ("centre_id", "material_id")
);
CREATE INDEX IF NOT EXISTS "centre_materials_material_id_idx" ON "centre_materials" ("material_id");
