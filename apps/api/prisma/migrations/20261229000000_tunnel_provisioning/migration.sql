-- Durable tunnel/DNS provisioning state (P2 review gate, 2026-12-29).
CREATE TABLE "projects"."tunnel_provisioning" (
    "host" TEXT NOT NULL,
    "project_id" TEXT,
    "deployment_id" TEXT,
    "state" TEXT NOT NULL DEFAULT 'PENDING',
    "desired_service" TEXT,
    "desired_dns" TEXT,
    "ingress_version" INTEGER,
    "dns_previous" JSONB,
    "last_error" TEXT,
    "error_class" VARCHAR(40),
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "verified_at" TIMESTAMPTZ,
    "removed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "tunnel_provisioning_pkey" PRIMARY KEY ("host")
);
