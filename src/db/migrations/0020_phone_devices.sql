CREATE TABLE "phone_devices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"secret_sha256" "bytea" NOT NULL,
	"key_id" text NOT NULL,
	"pub" "bytea" NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "phone_devices_secret_sha256_key" UNIQUE("secret_sha256"),
	CONSTRAINT "phone_devices_secret_sha256_check" CHECK (octet_length("phone_devices"."secret_sha256") = 32),
	CONSTRAINT "phone_devices_pub_check" CHECK (octet_length("phone_devices"."pub") = 65)
);
--> statement-breakpoint
CREATE TABLE "phone_pair_codes" (
	"code_sha256" "bytea" PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "phone_pair_codes_code_sha256_check" CHECK (octet_length("phone_pair_codes"."code_sha256") = 32)
);
--> statement-breakpoint
ALTER TABLE "owner_agent_approvals" ADD COLUMN "tier" smallint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "owner_agent_approvals" ADD COLUMN "nonce" text;--> statement-breakpoint
CREATE UNIQUE INDEX "phone_devices_one_active" ON "phone_devices" USING btree ((true)) WHERE "phone_devices"."removed_at" is null;--> statement-breakpoint
ALTER TABLE "owner_agent_approvals" ADD CONSTRAINT "owner_agent_approvals_tier_check" CHECK ("owner_agent_approvals"."tier" between 0 and 3);