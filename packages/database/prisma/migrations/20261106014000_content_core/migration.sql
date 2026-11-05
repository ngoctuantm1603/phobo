-- CreateEnum
CREATE TYPE "content_type" AS ENUM ('text', 'photo', 'multi_photo', 'link', 'video', 'reel', 'story');

-- CreateEnum
CREATE TYPE "content_status" AS ENUM ('draft', 'pending_approval', 'approved', 'rejected', 'archived');

-- CreateEnum
CREATE TYPE "media_mode" AS ENUM ('inherit', 'override');

-- CreateEnum
CREATE TYPE "approval_decision" AS ENUM ('approved', 'rejected');

-- CreateTable
CREATE TABLE "content_items" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "brand_id" UUID,
    "title" TEXT NOT NULL,
    "content_type" "content_type" NOT NULL,
    "status" "content_status" NOT NULL DEFAULT 'draft',
    "current_version_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "content_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_versions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "content_item_id" UUID NOT NULL,
    "version_no" INTEGER NOT NULL,
    "body" TEXT,
    "link_url" TEXT,
    "seed_comments" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "change_note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_version_media" (
    "organization_id" UUID NOT NULL,
    "content_version_id" UUID NOT NULL,
    "media_asset_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "content_version_media_pkey" PRIMARY KEY ("content_version_id","media_asset_id")
);

-- CreateTable
CREATE TABLE "content_variants" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "content_item_id" UUID NOT NULL,
    "facebook_page_id" UUID NOT NULL,
    "body_override" TEXT,
    "link_override" TEXT,
    "media_mode" "media_mode" NOT NULL DEFAULT 'inherit',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "content_variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_variant_media" (
    "organization_id" UUID NOT NULL,
    "content_variant_id" UUID NOT NULL,
    "media_asset_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "content_variant_media_pkey" PRIMARY KEY ("content_variant_id","media_asset_id")
);

-- CreateTable
CREATE TABLE "approvals" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "content_item_id" UUID NOT NULL,
    "content_version_id" UUID NOT NULL,
    "decision" "approval_decision" NOT NULL,
    "note" TEXT,
    "decided_by" UUID NOT NULL,
    "decided_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approvals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "content_items_organization_id_status_id_idx" ON "content_items"("organization_id", "status", "id");

-- CreateIndex
CREATE INDEX "content_items_organization_id_brand_id_id_idx" ON "content_items"("organization_id", "brand_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "content_items_id_organization_id_key" ON "content_items"("id", "organization_id");

-- CreateIndex
CREATE INDEX "content_versions_organization_id_content_item_id_version_no_idx" ON "content_versions"("organization_id", "content_item_id", "version_no");

-- CreateIndex
CREATE UNIQUE INDEX "content_versions_content_item_id_version_no_key" ON "content_versions"("content_item_id", "version_no");

-- CreateIndex
CREATE UNIQUE INDEX "content_versions_id_organization_id_key" ON "content_versions"("id", "organization_id");

-- CreateIndex
CREATE INDEX "content_version_media_organization_id_media_asset_id_idx" ON "content_version_media"("organization_id", "media_asset_id");

-- CreateIndex
CREATE INDEX "content_variants_organization_id_facebook_page_id_idx" ON "content_variants"("organization_id", "facebook_page_id");

-- CreateIndex
CREATE UNIQUE INDEX "content_variants_content_item_id_facebook_page_id_key" ON "content_variants"("content_item_id", "facebook_page_id");

-- CreateIndex
CREATE UNIQUE INDEX "content_variants_id_organization_id_key" ON "content_variants"("id", "organization_id");

-- CreateIndex
CREATE INDEX "content_variant_media_organization_id_media_asset_id_idx" ON "content_variant_media"("organization_id", "media_asset_id");

-- CreateIndex
CREATE INDEX "approvals_organization_id_content_item_id_decided_at_idx" ON "approvals"("organization_id", "content_item_id", "decided_at" DESC);

-- CreateIndex
CREATE INDEX "approvals_organization_id_content_version_id_decided_at_idx" ON "approvals"("organization_id", "content_version_id", "decided_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "approvals_id_organization_id_key" ON "approvals"("id", "organization_id");

-- AddForeignKey
ALTER TABLE "content_items" ADD CONSTRAINT "content_items_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_items" ADD CONSTRAINT "content_items_brand_id_organization_id_fkey" FOREIGN KEY ("brand_id", "organization_id") REFERENCES "brands"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_items" ADD CONSTRAINT "content_items_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_items" ADD CONSTRAINT "content_items_current_version_id_organization_id_fkey" FOREIGN KEY ("current_version_id", "organization_id") REFERENCES "content_versions"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_versions" ADD CONSTRAINT "content_versions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_versions" ADD CONSTRAINT "content_versions_content_item_id_organization_id_fkey" FOREIGN KEY ("content_item_id", "organization_id") REFERENCES "content_items"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_versions" ADD CONSTRAINT "content_versions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_version_media" ADD CONSTRAINT "content_version_media_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_version_media" ADD CONSTRAINT "content_version_media_content_version_id_organization_id_fkey" FOREIGN KEY ("content_version_id", "organization_id") REFERENCES "content_versions"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_version_media" ADD CONSTRAINT "content_version_media_media_asset_id_organization_id_fkey" FOREIGN KEY ("media_asset_id", "organization_id") REFERENCES "media_assets"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_variants" ADD CONSTRAINT "content_variants_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_variants" ADD CONSTRAINT "content_variants_content_item_id_organization_id_fkey" FOREIGN KEY ("content_item_id", "organization_id") REFERENCES "content_items"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_variants" ADD CONSTRAINT "content_variants_facebook_page_id_organization_id_fkey" FOREIGN KEY ("facebook_page_id", "organization_id") REFERENCES "facebook_pages"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_variants" ADD CONSTRAINT "content_variants_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_variant_media" ADD CONSTRAINT "content_variant_media_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_variant_media" ADD CONSTRAINT "content_variant_media_content_variant_id_organization_id_fkey" FOREIGN KEY ("content_variant_id", "organization_id") REFERENCES "content_variants"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_variant_media" ADD CONSTRAINT "content_variant_media_media_asset_id_organization_id_fkey" FOREIGN KEY ("media_asset_id", "organization_id") REFERENCES "media_assets"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_content_item_id_organization_id_fkey" FOREIGN KEY ("content_item_id", "organization_id") REFERENCES "content_items"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_content_version_id_organization_id_fkey" FOREIGN KEY ("content_version_id", "organization_id") REFERENCES "content_versions"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CONTENT-01 append-only guarantees (SCHEMA-v0.2 §8.2/§8.6).
CREATE TRIGGER content_versions_append_only
  BEFORE UPDATE OR DELETE ON "content_versions"
  FOR EACH ROW EXECUTE FUNCTION phobo_reject_mutation();

CREATE TRIGGER approvals_append_only
  BEFORE UPDATE OR DELETE ON "approvals"
  FOR EACH ROW EXECUTE FUNCTION phobo_reject_mutation();

