CREATE TABLE "buy_judgements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"buy_lead_id" uuid NOT NULL,
	"limits_version" integer,
	"decision" text NOT NULL,
	"reason" text NOT NULL,
	"asking_unit_minor" integer,
	"counter_unit_minor" integer,
	"quantity" integer,
	"currency" text,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "buy_leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" text NOT NULL,
	"contact_id" uuid,
	"call_id" uuid,
	"task_id" uuid,
	"description" text,
	"category" text,
	"quantity" integer,
	"asking_unit_minor" integer,
	"currency" text,
	"status" text DEFAULT 'open' NOT NULL,
	"counter_draft" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "buy_leads_source_check" CHECK ("buy_leads"."source" in ('call', 'owner')),
	CONSTRAINT "buy_leads_status_check" CHECK ("buy_leads"."status" in ('open', 'bought', 'declined')),
	CONSTRAINT "buy_leads_asking_check" CHECK ("buy_leads"."asking_unit_minor" is null or ("buy_leads"."asking_unit_minor" >= 0 and "buy_leads"."currency" is not null))
);
--> statement-breakpoint
CREATE TABLE "buying_limits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"rules" jsonb NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "buying_limits_version_key" UNIQUE("version"),
	CONSTRAINT "buying_limits_status_check" CHECK ("buying_limits"."status" in ('draft', 'active', 'retired')),
	CONSTRAINT "buying_limits_approved_check" CHECK ("buying_limits"."status" <> 'active' or ("buying_limits"."approved_by" is not null and "buying_limits"."approved_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "listing_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"facts_sha256" text NOT NULL,
	"approved_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"withdrawn_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_drafts_status_check" CHECK ("listing_drafts"."status" in ('draft', 'approved', 'published', 'withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "resale_conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"contact_id" uuid,
	"channel" text NOT NULL,
	"address" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resale_conversations_channel_check" CHECK ("resale_conversations"."channel" in ('sms', 'email', 'pasted')),
	CONSTRAINT "resale_conversations_status_check" CHECK ("resale_conversations"."status" in ('open', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "resale_handovers" (
	"appointment_id" uuid PRIMARY KEY NOT NULL,
	"product_request_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "resale_handovers_kind_check" CHECK ("resale_handovers"."kind" in ('pickup', 'delivery'))
);
--> statement-breakpoint
CREATE TABLE "resale_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"body" text NOT NULL,
	"outbound_message_id" uuid,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "resale_messages_direction_check" CHECK ("resale_messages"."direction" in ('inbound', 'reply_draft'))
);
--> statement-breakpoint
CREATE TABLE "resale_offer_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"policy_version" integer,
	"quantity" integer NOT NULL,
	"offered_unit_minor" integer NOT NULL,
	"currency" text,
	"decision" text NOT NULL,
	"result" jsonb NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid,
	"state" text DEFAULT 'proposed' NOT NULL,
	"title" text,
	"category" text,
	"condition" text,
	"measurements" text,
	"location" text,
	"owner_words" text,
	"proposal" jsonb,
	"proposal_by" text,
	"quantity_on_hand" integer DEFAULT 0 NOT NULL,
	"quantity_held" integer DEFAULT 0 NOT NULL,
	"quantity_returned" integer DEFAULT 0 NOT NULL,
	"quantity_sold" integer DEFAULT 0 NOT NULL,
	"unit_cost_minor" integer,
	"currency" text,
	"provenance" text,
	"is_seeded" boolean DEFAULT false NOT NULL,
	"confirmed_at" timestamp with time zone,
	"available_since" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_items_product_key" UNIQUE("product_id"),
	CONSTRAINT "stock_items_state_check" CHECK ("stock_items"."state" in ('proposed', 'available', 'held', 'sold', 'returned', 'written_off')),
	CONSTRAINT "stock_items_quantity_check" CHECK ("stock_items"."quantity_on_hand" >= 0 and "stock_items"."quantity_held" >= 0 and "stock_items"."quantity_held" <= "stock_items"."quantity_on_hand" and "stock_items"."quantity_returned" >= 0 and "stock_items"."quantity_sold" >= 0),
	CONSTRAINT "stock_items_cost_check" CHECK ("stock_items"."unit_cost_minor" is null or ("stock_items"."unit_cost_minor" >= 0 and "stock_items"."currency" is not null)),
	CONSTRAINT "stock_items_confirmed_check" CHECK (("stock_items"."state" = 'proposed') = ("stock_items"."confirmed_at" is null and "stock_items"."product_id" is null) or "stock_items"."state" = 'written_off')
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"on_hand_delta" integer DEFAULT 0 NOT NULL,
	"held_delta" integer DEFAULT 0 NOT NULL,
	"returned_delta" integer DEFAULT 0 NOT NULL,
	"sold_delta" integer DEFAULT 0 NOT NULL,
	"source_id" uuid,
	"recorded_by" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "stock_movements_kind_check" CHECK ("stock_movements"."kind" in ('opening', 'purchase', 'hold', 'release', 'hold_lapsed', 'sale', 'return', 'restock', 'write_off', 'count_correction')),
	CONSTRAINT "stock_movements_recorded_by_check" CHECK ("stock_movements"."recorded_by" in ('owner', 'system'))
);
--> statement-breakpoint
CREATE TABLE "stock_photos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"stored_name" text NOT NULL,
	"media_type" text NOT NULL,
	"byte_length" integer NOT NULL,
	"sha256" text NOT NULL,
	"added_at" timestamp with time zone NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "stock_photos_stored_name_key" UNIQUE("stored_name"),
	CONSTRAINT "stock_photos_item_sha_key" UNIQUE("item_id","sha256"),
	CONSTRAINT "stock_photos_media_type_check" CHECK ("stock_photos"."media_type" in ('image/jpeg', 'image/png', 'image/webp')),
	CONSTRAINT "stock_photos_byte_length_check" CHECK ("stock_photos"."byte_length" > 0)
);
--> statement-breakpoint
CREATE TABLE "stock_purchases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"buy_lead_id" uuid,
	"item_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"unit_cost_minor" integer NOT NULL,
	"currency" text NOT NULL,
	"limits_version" integer,
	"over_limit" boolean,
	"recorded_by" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "stock_purchases_recorded_by_check" CHECK ("stock_purchases"."recorded_by" = 'owner'),
	CONSTRAINT "stock_purchases_amount_check" CHECK ("stock_purchases"."quantity" > 0 and "stock_purchases"."unit_cost_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_returns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sale_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"refund_minor" integer NOT NULL,
	"currency" text NOT NULL,
	"reason" text NOT NULL,
	"recorded_by" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "stock_returns_reason_check" CHECK ("stock_returns"."reason" in ('faulty', 'not_as_described', 'changed_mind', 'wrong_item', 'other')),
	CONSTRAINT "stock_returns_amount_check" CHECK ("stock_returns"."quantity" > 0 and "stock_returns"."refund_minor" >= 0),
	CONSTRAINT "stock_returns_recorded_by_check" CHECK ("stock_returns"."recorded_by" = 'owner')
);
--> statement-breakpoint
CREATE TABLE "stock_sales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"product_request_id" uuid,
	"contact_id" uuid,
	"quantity" integer NOT NULL,
	"unit_price_minor" integer NOT NULL,
	"subtotal_minor" integer NOT NULL,
	"tax_mode" text NOT NULL,
	"tax_rate_bps" integer,
	"tax_minor" integer,
	"total_minor" integer,
	"net_minor" integer,
	"currency" text NOT NULL,
	"payment_method" text NOT NULL,
	"cost_minor" integer,
	"recorded_by" text NOT NULL,
	"sold_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "stock_sales_payment_method_check" CHECK ("stock_sales"."payment_method" in ('cash', 'e_transfer', 'card_terminal', 'cheque', 'bank_transfer', 'not_paid_yet', 'other')),
	CONSTRAINT "stock_sales_tax_mode_check" CHECK ("stock_sales"."tax_mode" in ('unknown', 'included', 'added')),
	CONSTRAINT "stock_sales_amount_check" CHECK ("stock_sales"."quantity" > 0 and "stock_sales"."unit_price_minor" >= 0 and "stock_sales"."subtotal_minor" >= 0),
	CONSTRAINT "stock_sales_recorded_by_check" CHECK ("stock_sales"."recorded_by" = 'owner')
);
--> statement-breakpoint
ALTER TABLE "buy_judgements" ADD CONSTRAINT "buy_judgements_buy_lead_id_buy_leads_id_fk" FOREIGN KEY ("buy_lead_id") REFERENCES "public"."buy_leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "buy_leads" ADD CONSTRAINT "buy_leads_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "buy_leads" ADD CONSTRAINT "buy_leads_call_id_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "buy_leads" ADD CONSTRAINT "buy_leads_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_drafts" ADD CONSTRAINT "listing_drafts_item_id_stock_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."stock_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resale_conversations" ADD CONSTRAINT "resale_conversations_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resale_conversations" ADD CONSTRAINT "resale_conversations_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resale_handovers" ADD CONSTRAINT "resale_handovers_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resale_handovers" ADD CONSTRAINT "resale_handovers_product_request_id_product_requests_id_fk" FOREIGN KEY ("product_request_id") REFERENCES "public"."product_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resale_messages" ADD CONSTRAINT "resale_messages_conversation_id_resale_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."resale_conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resale_messages" ADD CONSTRAINT "resale_messages_outbound_message_id_outbound_messages_id_fk" FOREIGN KEY ("outbound_message_id") REFERENCES "public"."outbound_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resale_offer_events" ADD CONSTRAINT "resale_offer_events_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_item_id_stock_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."stock_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_photos" ADD CONSTRAINT "stock_photos_item_id_stock_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."stock_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_purchases" ADD CONSTRAINT "stock_purchases_buy_lead_id_buy_leads_id_fk" FOREIGN KEY ("buy_lead_id") REFERENCES "public"."buy_leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_purchases" ADD CONSTRAINT "stock_purchases_item_id_stock_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."stock_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_returns" ADD CONSTRAINT "stock_returns_sale_id_stock_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."stock_sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_sales" ADD CONSTRAINT "stock_sales_item_id_stock_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."stock_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_sales" ADD CONSTRAINT "stock_sales_product_request_id_product_requests_id_fk" FOREIGN KEY ("product_request_id") REFERENCES "public"."product_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_sales" ADD CONSTRAINT "stock_sales_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "buy_judgements_lead_idx" ON "buy_judgements" USING btree ("buy_lead_id");--> statement-breakpoint
CREATE UNIQUE INDEX "buy_leads_task_idx" ON "buy_leads" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "buy_leads_status_idx" ON "buy_leads" USING btree ("status");--> statement-breakpoint
CREATE INDEX "buy_leads_contact_idx" ON "buy_leads" USING btree ("contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "buying_limits_one_active_idx" ON "buying_limits" USING btree ("status") WHERE "buying_limits"."status" = 'active';--> statement-breakpoint
CREATE INDEX "listing_drafts_item_idx" ON "listing_drafts" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "resale_conversations_product_idx" ON "resale_conversations" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "resale_conversations_contact_idx" ON "resale_conversations" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "resale_conversations_address_idx" ON "resale_conversations" USING btree ("address");--> statement-breakpoint
CREATE INDEX "resale_handovers_request_idx" ON "resale_handovers" USING btree ("product_request_id");--> statement-breakpoint
CREATE INDEX "resale_messages_conversation_idx" ON "resale_messages" USING btree ("conversation_id","at");--> statement-breakpoint
CREATE INDEX "resale_offer_events_conversation_idx" ON "resale_offer_events" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "resale_offer_events_product_idx" ON "resale_offer_events" USING btree ("product_id","at");--> statement-breakpoint
CREATE INDEX "stock_items_state_idx" ON "stock_items" USING btree ("state");--> statement-breakpoint
CREATE INDEX "stock_movements_item_idx" ON "stock_movements" USING btree ("item_id","at");--> statement-breakpoint
CREATE INDEX "stock_returns_sale_idx" ON "stock_returns" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "stock_sales_item_idx" ON "stock_sales" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "stock_sales_contact_idx" ON "stock_sales" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "stock_sales_sold_idx" ON "stock_sales" USING btree ("sold_at");--> statement-breakpoint
-- BEGIN CUSTOM SQL (lane resale): append-only records, as 0008. Re-add this block after a regenerate.
CREATE TRIGGER "stock_movements_append_only"
	BEFORE UPDATE OR DELETE ON "stock_movements"
	FOR EACH ROW EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
CREATE TRIGGER "stock_movements_no_truncate"
	BEFORE TRUNCATE ON "stock_movements"
	FOR EACH STATEMENT EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
ALTER TABLE "public"."stock_movements" ENABLE ALWAYS TRIGGER "stock_movements_append_only";--> statement-breakpoint
ALTER TABLE "public"."stock_movements" ENABLE ALWAYS TRIGGER "stock_movements_no_truncate";--> statement-breakpoint
CREATE TRIGGER "resale_offer_events_append_only"
	BEFORE UPDATE OR DELETE ON "resale_offer_events"
	FOR EACH ROW EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
CREATE TRIGGER "resale_offer_events_no_truncate"
	BEFORE TRUNCATE ON "resale_offer_events"
	FOR EACH STATEMENT EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
ALTER TABLE "public"."resale_offer_events" ENABLE ALWAYS TRIGGER "resale_offer_events_append_only";--> statement-breakpoint
ALTER TABLE "public"."resale_offer_events" ENABLE ALWAYS TRIGGER "resale_offer_events_no_truncate";--> statement-breakpoint
CREATE TRIGGER "buy_judgements_append_only"
	BEFORE UPDATE OR DELETE ON "buy_judgements"
	FOR EACH ROW EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
CREATE TRIGGER "buy_judgements_no_truncate"
	BEFORE TRUNCATE ON "buy_judgements"
	FOR EACH STATEMENT EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
ALTER TABLE "public"."buy_judgements" ENABLE ALWAYS TRIGGER "buy_judgements_append_only";--> statement-breakpoint
ALTER TABLE "public"."buy_judgements" ENABLE ALWAYS TRIGGER "buy_judgements_no_truncate";--> statement-breakpoint
CREATE TRIGGER "stock_purchases_append_only"
	BEFORE UPDATE OR DELETE ON "stock_purchases"
	FOR EACH ROW EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
CREATE TRIGGER "stock_purchases_no_truncate"
	BEFORE TRUNCATE ON "stock_purchases"
	FOR EACH STATEMENT EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
ALTER TABLE "public"."stock_purchases" ENABLE ALWAYS TRIGGER "stock_purchases_append_only";--> statement-breakpoint
ALTER TABLE "public"."stock_purchases" ENABLE ALWAYS TRIGGER "stock_purchases_no_truncate";--> statement-breakpoint
CREATE TRIGGER "stock_sales_append_only"
	BEFORE UPDATE OR DELETE ON "stock_sales"
	FOR EACH ROW EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
CREATE TRIGGER "stock_sales_no_truncate"
	BEFORE TRUNCATE ON "stock_sales"
	FOR EACH STATEMENT EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
ALTER TABLE "public"."stock_sales" ENABLE ALWAYS TRIGGER "stock_sales_append_only";--> statement-breakpoint
ALTER TABLE "public"."stock_sales" ENABLE ALWAYS TRIGGER "stock_sales_no_truncate";--> statement-breakpoint
CREATE TRIGGER "stock_returns_append_only"
	BEFORE UPDATE OR DELETE ON "stock_returns"
	FOR EACH ROW EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
CREATE TRIGGER "stock_returns_no_truncate"
	BEFORE TRUNCATE ON "stock_returns"
	FOR EACH STATEMENT EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
ALTER TABLE "public"."stock_returns" ENABLE ALWAYS TRIGGER "stock_returns_append_only";--> statement-breakpoint
ALTER TABLE "public"."stock_returns" ENABLE ALWAYS TRIGGER "stock_returns_no_truncate";
-- END CUSTOM SQL (lane resale)
