ALTER TABLE "change_orders" DROP CONSTRAINT "change_orders_state_check";--> statement-breakpoint
ALTER TABLE "estimates" DROP CONSTRAINT "estimates_state_check";--> statement-breakpoint
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_state_check";--> statement-breakpoint
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_paid_check";--> statement-breakpoint
ALTER TABLE "invoices" DROP CONSTRAINT "invoices_issued_check";--> statement-breakpoint
ALTER TABLE "purchase_requests" DROP CONSTRAINT "purchase_requests_state_check";--> statement-breakpoint
ALTER TABLE "change_orders" ADD COLUMN "message_id" uuid;--> statement-breakpoint
ALTER TABLE "estimates" ADD COLUMN "message_id" uuid;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "message_id" uuid;--> statement-breakpoint
ALTER TABLE "change_orders" ADD CONSTRAINT "change_orders_message_id_outbound_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."outbound_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimates" ADD CONSTRAINT "estimates_message_id_outbound_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."outbound_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_message_id_outbound_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."outbound_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_orders" ADD CONSTRAINT "change_orders_state_check" CHECK ("change_orders"."state" in ('draft', 'approved', 'awaiting_release', 'sent', 'accepted', 'declined', 'cancelled'));--> statement-breakpoint
ALTER TABLE "estimates" ADD CONSTRAINT "estimates_state_check" CHECK ("estimates"."state" in ('draft', 'approved', 'awaiting_release', 'sent', 'accepted', 'declined', 'expired'));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_state_check" CHECK ("invoices"."state" in ('draft', 'awaiting_release', 'issued', 'part_paid', 'paid', 'void'));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_paid_check" CHECK ("invoices"."credited_minor" >= 0 and "invoices"."paid_minor" >= 0 and "invoices"."paid_minor" <= "invoices"."total_minor" and ("invoices"."state" <> 'paid' or "invoices"."paid_minor" = "invoices"."total_minor") and ("invoices"."state" <> 'issued' or "invoices"."paid_minor" = 0) and ("invoices"."state" not in ('draft', 'awaiting_release', 'void') or "invoices"."paid_minor" = 0));--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_issued_check" CHECK ("invoices"."state" in ('draft', 'void') or ("invoices"."due_at" is not null and "invoices"."due_on" is not null and ("invoices"."state" = 'awaiting_release') = ("invoices"."issued_at" is null)));--> statement-breakpoint
ALTER TABLE "purchase_requests" ADD CONSTRAINT "purchase_requests_state_check" CHECK ("purchase_requests"."state" in ('draft', 'awaiting_release', 'sent', 'answered', 'closed', 'cancelled'));