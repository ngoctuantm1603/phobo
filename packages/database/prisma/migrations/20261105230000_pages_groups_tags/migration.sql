-- CreateTable
CREATE TABLE "page_groups" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "page_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "page_group_members" (
    "organization_id" UUID NOT NULL,
    "page_group_id" UUID NOT NULL,
    "facebook_page_id" UUID NOT NULL,

    CONSTRAINT "page_group_members_pkey" PRIMARY KEY ("page_group_id","facebook_page_id")
);

-- CreateTable
CREATE TABLE "page_tags" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "page_tags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "page_tag_links" (
    "organization_id" UUID NOT NULL,
    "page_tag_id" UUID NOT NULL,
    "facebook_page_id" UUID NOT NULL,

    CONSTRAINT "page_tag_links_pkey" PRIMARY KEY ("page_tag_id","facebook_page_id")
);

-- CreateIndex
CREATE INDEX "page_groups_organization_id_sort_order_id_idx" ON "page_groups"("organization_id", "sort_order", "id");

-- CreateIndex
CREATE UNIQUE INDEX "page_groups_organization_id_name_key" ON "page_groups"("organization_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "page_groups_id_organization_id_key" ON "page_groups"("id", "organization_id");

-- CreateIndex
CREATE INDEX "page_group_members_organization_id_facebook_page_id_idx" ON "page_group_members"("organization_id", "facebook_page_id");

-- CreateIndex
CREATE INDEX "page_tags_organization_id_name_idx" ON "page_tags"("organization_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "page_tags_organization_id_name_key" ON "page_tags"("organization_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "page_tags_id_organization_id_key" ON "page_tags"("id", "organization_id");

-- CreateIndex
CREATE INDEX "page_tag_links_organization_id_facebook_page_id_idx" ON "page_tag_links"("organization_id", "facebook_page_id");

-- AddForeignKey
ALTER TABLE "page_groups" ADD CONSTRAINT "page_groups_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "page_group_members" ADD CONSTRAINT "page_group_members_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "page_group_members" ADD CONSTRAINT "page_group_members_page_group_id_organization_id_fkey" FOREIGN KEY ("page_group_id", "organization_id") REFERENCES "page_groups"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "page_group_members" ADD CONSTRAINT "page_group_members_facebook_page_id_organization_id_fkey" FOREIGN KEY ("facebook_page_id", "organization_id") REFERENCES "facebook_pages"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "page_tags" ADD CONSTRAINT "page_tags_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "page_tag_links" ADD CONSTRAINT "page_tag_links_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "page_tag_links" ADD CONSTRAINT "page_tag_links_page_tag_id_organization_id_fkey" FOREIGN KEY ("page_tag_id", "organization_id") REFERENCES "page_tags"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "page_tag_links" ADD CONSTRAINT "page_tag_links_facebook_page_id_organization_id_fkey" FOREIGN KEY ("facebook_page_id", "organization_id") REFERENCES "facebook_pages"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

