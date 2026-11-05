-- CreateEnum
CREATE TYPE "campaign_status" AS ENUM ('draft', 'active', 'paused', 'completed', 'cancelled');

-- CreateTable
CREATE TABLE "campaigns" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "brand_id" UUID,
    "name" TEXT NOT NULL,
    "status" "campaign_status" NOT NULL DEFAULT 'draft',
    "created_by" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ NOT NULL,
    "ends_at" TIMESTAMPTZ,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_targets" (
    "organization_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "facebook_page_id" UUID NOT NULL,

    CONSTRAINT "campaign_targets_pkey" PRIMARY KEY ("campaign_id","facebook_page_id")
);

-- CreateTable
CREATE TABLE "campaign_contents" (
    "organization_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "content_item_id" UUID NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "mediaAssetId" UUID,

    CONSTRAINT "campaign_contents_pkey" PRIMARY KEY ("campaign_id","content_item_id")
);

-- CreateTable
CREATE TABLE "campaign_generations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "plan_hash" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publication_count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "campaign_generations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "campaigns_organization_id_status_id_idx" ON "campaigns"("organization_id", "status", "id");

-- CreateIndex
CREATE UNIQUE INDEX "campaigns_id_organization_id_key" ON "campaigns"("id", "organization_id");

-- CreateIndex
CREATE INDEX "campaign_targets_organization_id_facebook_page_id_idx" ON "campaign_targets"("organization_id", "facebook_page_id");

-- CreateIndex
CREATE INDEX "campaign_contents_organization_id_content_item_id_idx" ON "campaign_contents"("organization_id", "content_item_id");

-- CreateIndex
CREATE INDEX "campaign_generations_organization_id_campaign_id_created_at_idx" ON "campaign_generations"("organization_id", "campaign_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "campaign_generations_organization_id_idempotency_key_key" ON "campaign_generations"("organization_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_generations_id_organization_id_key" ON "campaign_generations"("id", "organization_id");

-- RenameForeignKey
ALTER TABLE "publications" RENAME CONSTRAINT "publications_approval_id_organization_id_content_version_id_fke" TO "publications_approval_id_organization_id_content_version_i_fkey";

-- AddForeignKey
ALTER TABLE "publications" ADD CONSTRAINT "publications_campaign_id_organization_id_fkey" FOREIGN KEY ("campaign_id", "organization_id") REFERENCES "campaigns"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "publications" ADD CONSTRAINT "publications_campaign_generation_id_organization_id_fkey" FOREIGN KEY ("campaign_generation_id", "organization_id") REFERENCES "campaign_generations"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_brand_id_organization_id_fkey" FOREIGN KEY ("brand_id", "organization_id") REFERENCES "brands"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_targets" ADD CONSTRAINT "campaign_targets_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_targets" ADD CONSTRAINT "campaign_targets_campaign_id_organization_id_fkey" FOREIGN KEY ("campaign_id", "organization_id") REFERENCES "campaigns"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_targets" ADD CONSTRAINT "campaign_targets_facebook_page_id_organization_id_fkey" FOREIGN KEY ("facebook_page_id", "organization_id") REFERENCES "facebook_pages"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_contents" ADD CONSTRAINT "campaign_contents_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_contents" ADD CONSTRAINT "campaign_contents_campaign_id_organization_id_fkey" FOREIGN KEY ("campaign_id", "organization_id") REFERENCES "campaigns"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_contents" ADD CONSTRAINT "campaign_contents_content_item_id_organization_id_fkey" FOREIGN KEY ("content_item_id", "organization_id") REFERENCES "content_items"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_contents" ADD CONSTRAINT "campaign_contents_mediaAssetId_fkey" FOREIGN KEY ("mediaAssetId") REFERENCES "media_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_generations" ADD CONSTRAINT "campaign_generations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_generations" ADD CONSTRAINT "campaign_generations_campaign_id_organization_id_fkey" FOREIGN KEY ("campaign_id", "organization_id") REFERENCES "campaigns"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_generations" ADD CONSTRAINT "campaign_generations_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "publication_attempts_organization_id_publication_id_attempt_no_" RENAME TO "publication_attempts_organization_id_publication_id_attempt_idx";

