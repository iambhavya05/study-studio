-- Phase 7.4 Follow-up: Ephemeral Guest Testing & Owner-Delegated Temporary Drive Storage
-- Adds drive_owner_user_id on stored_pdf_files and guest_temp_folder_id on user_drive_folders
-- so guest testers get isolated workspaces backed by temporary owner Drive storage.

ALTER TABLE public."user_drive_folders"
  ADD COLUMN IF NOT EXISTS "guest_temp_folder_id" TEXT;

ALTER TABLE public."stored_pdf_files"
  ADD COLUMN IF NOT EXISTS "drive_owner_user_id" TEXT;

CREATE INDEX IF NOT EXISTS "idx_stored_pdf_files_drive_owner"
  ON public."stored_pdf_files" ("drive_owner_user_id", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_users_role_created"
  ON public."users" ("role", "created_at");
