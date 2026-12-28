-- pending-list · 7: a fourth audience for a document, « Élèves payants ». Additive only: no
-- row changes, and the code before this file treats an unknown value as private.
ALTER TYPE "public"."material_visibility" ADD VALUE IF NOT EXISTS 'paying';
