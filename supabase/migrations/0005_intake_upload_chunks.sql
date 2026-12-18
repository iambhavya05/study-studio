-- =============================================================================
-- Study Studio — Chunked Intake Upload Staging Table + RLS
-- Migration: 0005_intake_upload_chunks.sql
--
-- Supports chunked staging of PDFs/images > 4 MB (up to 15 MB) so large
-- question papers like NLSAT'25 QP.pdf (11.99 MB) bypass serverless body caps.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public."intake_upload_chunks" (
  "upload_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "chunk_index" INTEGER NOT NULL,
  "total_chunks" INTEGER NOT NULL,
  "file_name" TEXT NOT NULL,
  "mime_type" TEXT NOT NULL,
  "byte_length" INTEGER NOT NULL,
  "data_b64" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  PRIMARY KEY ("upload_id", "chunk_index")
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_intake_upload_chunks_user_id'
  ) THEN
    ALTER TABLE public."intake_upload_chunks"
      ADD CONSTRAINT "fk_intake_upload_chunks_user_id"
      FOREIGN KEY ("user_id") REFERENCES public."users"("id") ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "idx_intake_upload_chunks_user"
  ON public."intake_upload_chunks" ("user_id", "created_at");

ALTER TABLE public."intake_upload_chunks" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "intake_upload_chunks_tenant_isolation" ON public."intake_upload_chunks";
CREATE POLICY "intake_upload_chunks_tenant_isolation" ON public."intake_upload_chunks"
  FOR ALL
  USING ("user_id" = (SELECT public.current_app_user_id()))
  WITH CHECK ("user_id" = (SELECT public.current_app_user_id()));
