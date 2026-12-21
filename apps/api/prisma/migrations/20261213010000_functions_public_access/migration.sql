-- AlterTable: public HTTP access for functions (B4 — public URL + CORS + auth pass-through)
ALTER TABLE "functions"."instances" ADD COLUMN "is_public" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "functions"."instances" ADD COLUMN "public_token" VARCHAR(128);
ALTER TABLE "functions"."instances" ADD COLUMN "public_cors" VARCHAR(512);

-- CreateIndex
CREATE UNIQUE INDEX "instances_public_token_key" ON "functions"."instances" ("public_token");

-- CreateIndex
CREATE INDEX "instances_project_id_is_public_idx" ON "functions"."instances" ("project_id", "is_public");
