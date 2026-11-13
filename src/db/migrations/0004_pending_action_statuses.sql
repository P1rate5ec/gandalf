ALTER TYPE "public"."pending_action_status" RENAME VALUE 'cancelled' TO 'declined';--> statement-breakpoint
ALTER TYPE "public"."pending_action_status" ADD VALUE 'failed';
