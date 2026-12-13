CREATE TABLE "owner_agent_phone_devices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"token_sha256" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "owner_agent_phone_devices_token_key" UNIQUE("token_sha256"),
	CONSTRAINT "owner_agent_phone_devices_token_check" CHECK ("owner_agent_phone_devices"."token_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "owner_agent_phone_devices_name_check" CHECK (char_length("owner_agent_phone_devices"."name") between 1 and 60)
);
--> statement-breakpoint
CREATE TABLE "owner_agent_phone_pairing_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code_sha256" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"device_id" uuid,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"locked_at" timestamp with time zone,
	CONSTRAINT "owner_agent_phone_pairing_codes_code_key" UNIQUE("code_sha256"),
	CONSTRAINT "owner_agent_phone_pairing_codes_code_check" CHECK ("owner_agent_phone_pairing_codes"."code_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "owner_agent_phone_pairing_codes_used_check" CHECK (("owner_agent_phone_pairing_codes"."used_at" is null) = ("owner_agent_phone_pairing_codes"."device_id" is null)),
	CONSTRAINT "owner_agent_phone_pairing_codes_attempts_check" CHECK ("owner_agent_phone_pairing_codes"."failed_attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "owner_agent_phone_pairing_codes" ADD CONSTRAINT "owner_agent_phone_pairing_codes_device_id_owner_agent_phone_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."owner_agent_phone_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "owner_agent_phone_pairing_codes_open_idx" ON "owner_agent_phone_pairing_codes" USING btree ("used_at","locked_at","expires_at");