CREATE TABLE "owner_agent_phone_push_items" (
	"device_id" uuid NOT NULL,
	"item_key" text NOT NULL,
	"message_id" uuid,
	"noticed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "owner_agent_phone_push_items_pkey" PRIMARY KEY("device_id","item_key"),
	CONSTRAINT "owner_agent_phone_push_items_key_check" CHECK ("owner_agent_phone_push_items"."item_key" ~ '^[a-z_]{1,20}:[A-Za-z0-9_-]{1,80}$')
);
--> statement-breakpoint
CREATE TABLE "owner_agent_phone_push_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"device_id" uuid NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"urgent" boolean NOT NULL,
	"items" integer NOT NULL,
	"ticket_id" text,
	"state" text NOT NULL,
	"error" text,
	"checked_at" timestamp with time zone,
	CONSTRAINT "owner_agent_phone_push_messages_state_check" CHECK ("owner_agent_phone_push_messages"."state" in ('accepted', 'delivered', 'failed')),
	CONSTRAINT "owner_agent_phone_push_messages_items_check" CHECK ("owner_agent_phone_push_messages"."items" >= 0),
	CONSTRAINT "owner_agent_phone_push_messages_error_check" CHECK ("owner_agent_phone_push_messages"."error" is null or "owner_agent_phone_push_messages"."error" ~ '^[A-Za-z_]{1,64}$'),
	CONSTRAINT "owner_agent_phone_push_messages_ticket_check" CHECK ("owner_agent_phone_push_messages"."ticket_id" is null or char_length("owner_agent_phone_push_messages"."ticket_id") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "owner_agent_phone_push_tokens" (
	"device_id" uuid PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"platform" text NOT NULL,
	"urgent_only" boolean DEFAULT false NOT NULL,
	"registered_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"dropped_at" timestamp with time zone,
	"dropped_reason" text,
	CONSTRAINT "owner_agent_phone_push_tokens_token_key" UNIQUE("token"),
	CONSTRAINT "owner_agent_phone_push_tokens_token_check" CHECK ("owner_agent_phone_push_tokens"."token" ~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{8,200}\]$'),
	CONSTRAINT "owner_agent_phone_push_tokens_platform_check" CHECK ("owner_agent_phone_push_tokens"."platform" in ('ios', 'android')),
	CONSTRAINT "owner_agent_phone_push_tokens_dropped_check" CHECK (("owner_agent_phone_push_tokens"."dropped_at" is null) = ("owner_agent_phone_push_tokens"."dropped_reason" is null) and ("owner_agent_phone_push_tokens"."dropped_reason" is null or "owner_agent_phone_push_tokens"."dropped_reason" in ('device_not_registered', 'unpaired', 'turned_off')))
);
--> statement-breakpoint
ALTER TABLE "owner_agent_phone_push_items" ADD CONSTRAINT "owner_agent_phone_push_items_device_id_owner_agent_phone_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."owner_agent_phone_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_agent_phone_push_items" ADD CONSTRAINT "owner_agent_phone_push_items_message_id_owner_agent_phone_push_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."owner_agent_phone_push_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_agent_phone_push_messages" ADD CONSTRAINT "owner_agent_phone_push_messages_device_id_owner_agent_phone_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."owner_agent_phone_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_agent_phone_push_tokens" ADD CONSTRAINT "owner_agent_phone_push_tokens_device_id_owner_agent_phone_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."owner_agent_phone_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "owner_agent_phone_push_messages_device_idx" ON "owner_agent_phone_push_messages" USING btree ("device_id","sent_at");--> statement-breakpoint
CREATE INDEX "owner_agent_phone_push_messages_state_idx" ON "owner_agent_phone_push_messages" USING btree ("state","sent_at");