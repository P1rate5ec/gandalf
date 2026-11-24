/**
 * O-6: every text, varchar and JSON column, classified once ("table.column", as in
 * SQL). Personal columns are purged by age (retention_age.ts) or erased with their
 * contact (retention.ts); the rest are kept. A new column fails the coverage test
 * until it is classified here.
 */

export const PERSONAL_DATA_COLUMNS: readonly string[] = [
	"contacts.full_name",
	"contacts.phone_e164",
	"contacts.phone_raw",
	"contacts.email",
	"contacts.preferred_contact_method",
	"contacts.notes",
	"job_sites.address_text",
	"job_sites.notes",
	// Expires with business records (record_days), not with call data.
	"calls.from_e164",
	"calls.summary",
	"call_turns.text",
	"call_turns.metrics",
	"leads.job_type",
	"leads.location_text",
	"leads.timing_text",
	"leads.budget_text",
	"leads.details",
	"appointments.purpose",
	"tasks.title",
	"tasks.body",
	"product_requests.terms",
	"pending_actions.payload",
	// A hash of a phone number or name is reversible by guessing.
	"pending_actions.payload_hash",
	"pending_actions.read_back",
	"pending_actions.result",
	"tool_invocations.args",
	"tool_invocations.result",
	"outbound_messages.to_address",
	"outbound_messages.body",
	"outbound_messages.error",
];

export const NOT_PERSONAL_COLUMNS: readonly string[] = [
	"calls.direction",
	"calls.provider",
	"calls.provider_call_id",
	// The business line, not the caller's.
	"calls.to_e164",
	"appointments.resource_id",
	"product_requests.currency",
	"pending_actions.tool_name",
	"tool_invocations.tool_call_id",
	"tool_invocations.tool_name",
	"tool_invocations.status",
	"outbound_messages.channel",
	"outbound_messages.template",
	"outbound_messages.idempotency_key",
	"products.sku",
	"products.name",
	"products.description",
	"products.category",
	"products.currency",
	"products.source",
	"negotiation_policies.rules",
	// The owner, not a caller.
	"negotiation_policies.approved_by",
	// Append-only; structured ids and counts only (R-21, mutation N24).
	"negotiation_events.result",
	// Kinds, states and the owner's own name; the caller's words are in the task.
	"owner_alerts.kind",
	"owner_alerts.status",
	"owner_alerts.acknowledged_by",
	"consent_records.status",
	"consent_records.wording_version",
	// Append-only; ids and counts only (audit_no_personal_values.test.ts).
	"audit_events.actor_id",
	"audit_events.action",
	"audit_events.entity_type",
	"audit_events.entity_id",
	"audit_events.data",
];
