-- MEDIA-01: tenant media assets.
CREATE TYPE "media_kind" AS ENUM ('image', 'video');
CREATE TYPE "media_status" AS ENUM ('processing', 'ready', 'invalid');

CREATE TABLE "media_assets" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "uploaded_by" UUID NOT NULL,
    "kind" "media_kind" NOT NULL,
    "storage_key" TEXT NOT NULL,
    "original_name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "sha256" TEXT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "duration_ms" INTEGER,
    "thumbnail_key" TEXT,
    "probe" JSONB NOT NULL DEFAULT '{}',
    "status" "media_status" NOT NULL DEFAULT 'processing',
    "deleted_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "media_assets_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "media_assets_organization_id_sha256_key" ON "media_assets"("organization_id", "sha256");
CREATE UNIQUE INDEX "media_assets_id_organization_id_key" ON "media_assets"("id", "organization_id");
CREATE INDEX "media_assets_organization_id_status_id_idx" ON "media_assets"("organization_id", "status", "id");
CREATE INDEX "media_assets_uploaded_by_idx" ON "media_assets"("uploaded_by");

ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_uploaded_by_fkey"
  FOREIGN KEY ("uploaded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
