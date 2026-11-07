CREATE TYPE "campaign_kind" AS ENUM ('standard', 'cross_promo');

ALTER TABLE "campaigns"
ADD COLUMN "kind" "campaign_kind" NOT NULL DEFAULT 'standard',
ADD COLUMN "target_page_id" UUID;

CREATE INDEX "campaigns_organization_id_kind_target_page_id_idx"
ON "campaigns"("organization_id", "kind", "target_page_id");

ALTER TABLE "campaigns"
ADD CONSTRAINT "campaigns_target_page_id_organization_id_fkey"
FOREIGN KEY ("target_page_id", "organization_id")
REFERENCES "facebook_pages"("id", "organization_id")
ON DELETE RESTRICT ON UPDATE CASCADE;
