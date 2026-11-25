CREATE TABLE "change_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer GENERATED ALWAYS AS IDENTITY (sequence name "change_orders_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"job_id" uuid NOT NULL,
	"state" text DEFAULT 'draft' NOT NULL,
	"title" text NOT NULL,
	"currency" text NOT NULL,
	"subtotal_minor" integer NOT NULL,
	"tax_status" text NOT NULL,
	"tax_rate_bps" integer,
	"tax_minor" integer,
	"total_minor" integer NOT NULL,
	"approved_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"accepted_by" text,
	"closed_at" timestamp with time zone,
	"invoice_id" uuid,
	"is_seeded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "change_orders_number_key" UNIQUE("number"),
	CONSTRAINT "change_orders_state_check" CHECK ("change_orders"."state" in ('draft', 'approved', 'sent', 'accepted', 'declined', 'cancelled')),
	CONSTRAINT "change_orders_totals_check" CHECK ("change_orders"."currency" ~ '^[A-Z]{3}$' and "change_orders"."subtotal_minor" >= 0 and "change_orders"."total_minor" >= 0 and "change_orders"."tax_status" in ('unknown', 'included', 'added') and ("change_orders"."tax_status" = 'added') = ("change_orders"."tax_minor" is not null)),
	CONSTRAINT "change_orders_accepted_check" CHECK (("change_orders"."state" = 'accepted') = ("change_orders"."accepted_at" is not null and "change_orders"."accepted_by" is not distinct from 'owner')),
	CONSTRAINT "change_orders_billed_check" CHECK ("change_orders"."invoice_id" is null or "change_orders"."state" = 'accepted')
);
--> statement-breakpoint
CREATE TABLE "deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"supplier_id" uuid NOT NULL,
	"job_id" uuid,
	"purchase_request_id" uuid,
	"items" text NOT NULL,
	"expected_from" timestamp with time zone NOT NULL,
	"expected_to" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'expected' NOT NULL,
	"closed_at" timestamp with time zone,
	"is_seeded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deliveries_state_check" CHECK ("deliveries"."state" in ('expected', 'arrived', 'cancelled')),
	CONSTRAINT "deliveries_window_check" CHECK ("deliveries"."expected_to" > "deliveries"."expected_from")
);
--> statement-breakpoint
CREATE TABLE "estimate_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"estimate_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"notes" text,
	"currency" text NOT NULL,
	"subtotal_minor" integer NOT NULL,
	"tax_status" text NOT NULL,
	"tax_rate_bps" integer,
	"tax_minor" integer,
	"total_minor" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "estimate_versions_key" UNIQUE("estimate_id","version"),
	CONSTRAINT "estimate_versions_totals_check" CHECK ("estimate_versions"."currency" ~ '^[A-Z]{3}$' and "estimate_versions"."subtotal_minor" >= 0 and "estimate_versions"."total_minor" >= 0 and "estimate_versions"."tax_status" in ('unknown', 'included', 'added') and ("estimate_versions"."tax_status" = 'added') = ("estimate_versions"."tax_minor" is not null))
);
--> statement-breakpoint
CREATE TABLE "estimates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer GENERATED ALWAYS AS IDENTITY (sequence name "estimates_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"contact_id" uuid NOT NULL,
	"lead_id" uuid,
	"product_request_id" uuid,
	"job_id" uuid,
	"state" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"title" text NOT NULL,
	"notes" text,
	"currency" text NOT NULL,
	"subtotal_minor" integer NOT NULL,
	"tax_status" text NOT NULL,
	"tax_rate_bps" integer,
	"tax_minor" integer,
	"total_minor" integer NOT NULL,
	"valid_until" timestamp with time zone,
	"approved_at" timestamp with time zone,
	"approved_by" text,
	"sent_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"is_seeded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "estimates_number_key" UNIQUE("number"),
	CONSTRAINT "estimates_state_check" CHECK ("estimates"."state" in ('draft', 'approved', 'sent', 'accepted', 'declined', 'expired')),
	CONSTRAINT "estimates_totals_check" CHECK ("estimates"."currency" ~ '^[A-Z]{3}$' and "estimates"."subtotal_minor" >= 0 and "estimates"."total_minor" >= 0 and "estimates"."tax_status" in ('unknown', 'included', 'added') and ("estimates"."tax_status" = 'added') = ("estimates"."tax_minor" is not null)),
	CONSTRAINT "estimates_approved_check" CHECK ("estimates"."state" in ('draft', 'expired') or ("estimates"."approved_at" is not null and "estimates"."approved_by" = 'owner')),
	CONSTRAINT "estimates_subject_check" CHECK ("estimates"."lead_id" is null or "estimates"."product_request_id" is null)
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer GENERATED ALWAYS AS IDENTITY (sequence name "invoices_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"contact_id" uuid NOT NULL,
	"job_id" uuid,
	"estimate_id" uuid,
	"kind" text NOT NULL,
	"state" text DEFAULT 'draft' NOT NULL,
	"title" text NOT NULL,
	"currency" text NOT NULL,
	"subtotal_minor" integer NOT NULL,
	"tax_status" text NOT NULL,
	"tax_rate_bps" integer,
	"tax_minor" integer,
	"total_minor" integer NOT NULL,
	"credited_minor" integer DEFAULT 0 NOT NULL,
	"paid_minor" integer DEFAULT 0 NOT NULL,
	"due_on" date,
	"due_at" timestamp with time zone,
	"issued_at" timestamp with time zone,
	"disputed_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"is_seeded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoices_number_key" UNIQUE("number"),
	CONSTRAINT "invoices_kind_check" CHECK ("invoices"."kind" in ('deposit', 'progress', 'final', 'other')),
	CONSTRAINT "invoices_state_check" CHECK ("invoices"."state" in ('draft', 'issued', 'part_paid', 'paid', 'void')),
	CONSTRAINT "invoices_totals_check" CHECK ("invoices"."currency" ~ '^[A-Z]{3}$' and "invoices"."subtotal_minor" >= 0 and "invoices"."total_minor" >= 0 and "invoices"."tax_status" in ('unknown', 'included', 'added') and ("invoices"."tax_status" = 'added') = ("invoices"."tax_minor" is not null)),
	CONSTRAINT "invoices_paid_check" CHECK ("invoices"."credited_minor" >= 0 and "invoices"."paid_minor" >= 0 and "invoices"."paid_minor" <= "invoices"."total_minor" and ("invoices"."state" <> 'paid' or "invoices"."paid_minor" = "invoices"."total_minor") and ("invoices"."state" <> 'issued' or "invoices"."paid_minor" = 0) and ("invoices"."state" not in ('draft', 'void') or "invoices"."paid_minor" = 0)),
	CONSTRAINT "invoices_issued_check" CHECK ("invoices"."state" in ('draft', 'void') or ("invoices"."issued_at" is not null and "invoices"."due_at" is not null and "invoices"."due_on" is not null))
);
--> statement-breakpoint
CREATE TABLE "job_photos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"media_type" text NOT NULL,
	"bytes" integer NOT NULL,
	"content_sha256" text NOT NULL,
	"caption" text,
	"stage" text NOT NULL,
	"removed_at" timestamp with time zone,
	"file_deleted_at" timestamp with time zone,
	"is_seeded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "job_photos_file_name_key" UNIQUE("file_name"),
	CONSTRAINT "job_photos_stage_check" CHECK ("job_photos"."stage" in ('before', 'during', 'after', 'issue', 'delivery')),
	CONSTRAINT "job_photos_media_type_check" CHECK ("job_photos"."media_type" in ('image/jpeg', 'image/png', 'image/webp')),
	CONSTRAINT "job_photos_file_name_check" CHECK ("job_photos"."file_name" ~ '^[0-9a-f]{32}[.](jpg|png|webp)$'),
	CONSTRAINT "job_photos_deleted_check" CHECK ("job_photos"."file_deleted_at" is null or "job_photos"."removed_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "office_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"estimate_id" uuid,
	"version" integer,
	"change_order_id" uuid,
	"invoice_id" uuid,
	"seq" integer NOT NULL,
	"description" text NOT NULL,
	"unit" text NOT NULL,
	"quantity" numeric(12, 4) NOT NULL,
	"unit_minor" integer NOT NULL,
	"markup_bps" integer DEFAULT 0 NOT NULL,
	"amount_minor" integer NOT NULL,
	"tax_class" text NOT NULL,
	"price_source" text NOT NULL,
	"price_book_item_id" uuid,
	"owner_words" text,
	CONSTRAINT "office_lines_document_check" CHECK (num_nonnulls("office_lines"."estimate_id", "office_lines"."change_order_id", "office_lines"."invoice_id") = 1 and ("office_lines"."estimate_id" is null) = ("office_lines"."version" is null)),
	CONSTRAINT "office_lines_money_check" CHECK ("office_lines"."quantity" > 0 and "office_lines"."unit_minor" >= 0 and "office_lines"."amount_minor" >= 0 and "office_lines"."markup_bps" between 0 and 100000),
	CONSTRAINT "office_lines_tax_class_check" CHECK ("office_lines"."tax_class" in ('standard', 'exempt')),
	CONSTRAINT "office_lines_price_source_check" CHECK ("office_lines"."price_source" in ('price_book', 'owner', 'document') and ("office_lines"."price_source" <> 'price_book' or "office_lines"."price_book_item_id" is not null) and ("office_lines"."price_source" <> 'owner' or "office_lines"."owner_words" is not null))
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"amount_minor" integer NOT NULL,
	"currency" text NOT NULL,
	"method" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"reverses_id" uuid,
	"recorded_by" text NOT NULL,
	"is_seeded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_reverses_key" UNIQUE("reverses_id"),
	CONSTRAINT "payments_amount_check" CHECK ("payments"."amount_minor" > 0),
	CONSTRAINT "payments_method_check" CHECK ("payments"."method" in ('cash', 'cheque', 'e_transfer', 'bank_transfer', 'other')),
	CONSTRAINT "payments_recorded_by_check" CHECK ("payments"."recorded_by" = 'owner')
);
--> statement-breakpoint
CREATE TABLE "price_book_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"description" text NOT NULL,
	"unit" text NOT NULL,
	"cost_minor" integer,
	"price_minor" integer NOT NULL,
	"currency" text NOT NULL,
	"tax_class" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"source" text NOT NULL,
	"is_seeded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "price_book_items_code_key" UNIQUE("code"),
	CONSTRAINT "price_book_items_money_check" CHECK ("price_book_items"."price_minor" >= 0 and ("price_book_items"."cost_minor" is null or "price_book_items"."cost_minor" >= 0) and "price_book_items"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "price_book_items_tax_class_check" CHECK ("price_book_items"."tax_class" in ('standard', 'exempt')),
	CONSTRAINT "price_book_items_source_check" CHECK ("price_book_items"."source" in ('csv', 'owner'))
);
--> statement-breakpoint
CREATE TABLE "purchase_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer GENERATED ALWAYS AS IDENTITY (sequence name "purchase_requests_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"supplier_id" uuid NOT NULL,
	"job_id" uuid,
	"state" text DEFAULT 'draft' NOT NULL,
	"items" text NOT NULL,
	"needed_by" date,
	"message_id" uuid,
	"sent_at" timestamp with time zone,
	"is_seeded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchase_requests_number_key" UNIQUE("number"),
	CONSTRAINT "purchase_requests_state_check" CHECK ("purchase_requests"."state" in ('draft', 'sent', 'answered', 'closed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "supplier_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"supplier_id" uuid NOT NULL,
	"job_id" uuid,
	"purchase_request_id" uuid,
	"call_task_id" uuid,
	"flag_task_id" uuid,
	"kind" text NOT NULL,
	"state" text DEFAULT 'recorded' NOT NULL,
	"said" text NOT NULL,
	"amount_minor" integer,
	"currency" text,
	"decided_at" timestamp with time zone,
	"decided_by" text,
	"is_seeded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_records_kind_check" CHECK ("supplier_records"."kind" in ('quote', 'backorder', 'substitution', 'price_change', 'note')),
	CONSTRAINT "supplier_records_state_check" CHECK ("supplier_records"."state" in ('recorded', 'agreed', 'refused') and ("supplier_records"."state" = 'recorded') = ("supplier_records"."decided_at" is null) and ("supplier_records"."decided_by" is null or "supplier_records"."decided_by" = 'owner') and ("supplier_records"."decided_at" is null) = ("supplier_records"."decided_by" is null)),
	CONSTRAINT "supplier_records_amount_check" CHECK (("supplier_records"."amount_minor" is null) = ("supplier_records"."currency" is null) and ("supplier_records"."amount_minor" is null or "supplier_records"."amount_minor" >= 0))
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"contact_id" uuid,
	"phone_e164" text,
	"email" text,
	"notes" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"is_seeded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suppliers_name_key" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "change_orders" ADD CONSTRAINT "change_orders_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_orders" ADD CONSTRAINT "change_orders_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_purchase_request_id_purchase_requests_id_fk" FOREIGN KEY ("purchase_request_id") REFERENCES "public"."purchase_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimate_versions" ADD CONSTRAINT "estimate_versions_estimate_id_estimates_id_fk" FOREIGN KEY ("estimate_id") REFERENCES "public"."estimates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimates" ADD CONSTRAINT "estimates_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimates" ADD CONSTRAINT "estimates_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimates" ADD CONSTRAINT "estimates_product_request_id_product_requests_id_fk" FOREIGN KEY ("product_request_id") REFERENCES "public"."product_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimates" ADD CONSTRAINT "estimates_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_estimate_id_estimates_id_fk" FOREIGN KEY ("estimate_id") REFERENCES "public"."estimates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_photos" ADD CONSTRAINT "job_photos_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "office_lines" ADD CONSTRAINT "office_lines_estimate_id_estimates_id_fk" FOREIGN KEY ("estimate_id") REFERENCES "public"."estimates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "office_lines" ADD CONSTRAINT "office_lines_change_order_id_change_orders_id_fk" FOREIGN KEY ("change_order_id") REFERENCES "public"."change_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "office_lines" ADD CONSTRAINT "office_lines_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "office_lines" ADD CONSTRAINT "office_lines_price_book_item_id_price_book_items_id_fk" FOREIGN KEY ("price_book_item_id") REFERENCES "public"."price_book_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_message_id_outbound_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."outbound_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_records" ADD CONSTRAINT "supplier_records_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_records" ADD CONSTRAINT "supplier_records_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_records" ADD CONSTRAINT "supplier_records_purchase_request_id_purchase_requests_id_fk" FOREIGN KEY ("purchase_request_id") REFERENCES "public"."purchase_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_records" ADD CONSTRAINT "supplier_records_call_task_id_tasks_id_fk" FOREIGN KEY ("call_task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_records" ADD CONSTRAINT "supplier_records_flag_task_id_tasks_id_fk" FOREIGN KEY ("flag_task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "change_orders_job_idx" ON "change_orders" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "deliveries_job_idx" ON "deliveries" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "deliveries_expected_idx" ON "deliveries" USING btree ("state","expected_from");--> statement-breakpoint
CREATE INDEX "estimates_contact_idx" ON "estimates" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "estimates_state_idx" ON "estimates" USING btree ("state");--> statement-breakpoint
CREATE INDEX "invoices_contact_idx" ON "invoices" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "invoices_job_idx" ON "invoices" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "invoices_state_due_idx" ON "invoices" USING btree ("state","due_at");--> statement-breakpoint
CREATE INDEX "job_photos_job_idx" ON "job_photos" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "office_lines_estimate_idx" ON "office_lines" USING btree ("estimate_id","version");--> statement-breakpoint
CREATE INDEX "office_lines_change_order_idx" ON "office_lines" USING btree ("change_order_id");--> statement-breakpoint
CREATE INDEX "office_lines_invoice_idx" ON "office_lines" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "payments_invoice_idx" ON "payments" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "payments_received_idx" ON "payments" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "purchase_requests_supplier_idx" ON "purchase_requests" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "purchase_requests_job_idx" ON "purchase_requests" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "supplier_records_supplier_idx" ON "supplier_records" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "supplier_records_job_idx" ON "supplier_records" USING btree ("job_id");--> statement-breakpoint
-- Hand-written block (lane office; drizzle-kit cannot express it). Payments are append-only,
-- with the same function as 0001, enabled ALWAYS as 0005 does: a mistake is undone by a
-- reversal row. The table holds no free text. Keep this block at the end when regenerating.
ALTER TABLE "payments" ADD CONSTRAINT "payments_reverses_id_payments_id_fk" FOREIGN KEY ("reverses_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE TRIGGER "payments_append_only"
	BEFORE UPDATE OR DELETE ON "payments"
	FOR EACH ROW EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
CREATE TRIGGER "payments_no_truncate"
	BEFORE TRUNCATE ON "payments"
	FOR EACH STATEMENT EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
ALTER TABLE "public"."payments" ENABLE ALWAYS TRIGGER "payments_append_only";--> statement-breakpoint
ALTER TABLE "public"."payments" ENABLE ALWAYS TRIGGER "payments_no_truncate";
