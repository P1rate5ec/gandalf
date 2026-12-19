/**
 * The agents this system runs. The model leads the conversation. Code owns
 * facts, money, and authority. Each agent has a tool list and a harm ceiling.
 * Nothing here calls a model or a tool.
 *
 * "owner_assistant" is the Hermes role Bobby asked for: an owner-side agent
 * that can use a computer. It is our own companion, not Nous Research's Hermes
 * Agent. That product's security policy says nothing inside its process is a
 * boundary, so it is not wired in (D-080).
 */

export interface AgentRole {
	readonly id: string;
	readonly title: string;
	/** Tools the agent may be offered. Code still checks each call. */
	readonly tools: readonly string[];
	/** Highest harm tier the agent may request. Tier 2 and above need a person. */
	readonly harm_ceiling: 0 | 1 | 2 | 3 | 4;
	readonly facts: "code";
	readonly sends_messages: boolean;
	readonly writes_database: boolean;
	readonly sees_card_data: false;
}

export const AGENT_ROSTER: readonly AgentRole[] = [
	{
		id: "receptionist",
		title: "Public receptionist",
		tools: [
			"get_business_info",
			"check_service_area",
			"find_appointment_slots",
			"book_appointment",
			"save_caller_details",
			"get_my_appointments",
			"cancel_appointment",
			"reschedule_appointment",
			"create_lead",
			"search_products",
			"get_product_quote",
			"request_product_hold",
			"request_callback",
			"record_request",
			"request_confirmation_message",
			"transfer_to_human",
			"end_call",
			"report_urgent_situation",
			"evaluate_offer",
		],
		harm_ceiling: 4,
		facts: "code",
		sends_messages: false,
		writes_database: false,
		sees_card_data: false,
	},
	{
		id: "follow_up",
		title: "Follow-up",
		tools: ["plan_claim"],
		harm_ceiling: 2,
		facts: "code",
		sends_messages: false,
		writes_database: false,
		sees_card_data: false,
	},
	{
		id: "scheduling",
		title: "Scheduling",
		tools: ["find_appointment_slots", "book_appointment"],
		harm_ceiling: 2,
		facts: "code",
		sends_messages: false,
		writes_database: false,
		sees_card_data: false,
	},
	{
		id: "owner_assistant",
		title: "Owner assistant (Hermes role)",
		tools: [
			"screenshot",
			"mouse_move",
			"scroll",
			"click",
			"type",
			"key",
			"open_app",
			"open_file",
			"read_crm_counts",
		],
		harm_ceiling: 2,
		facts: "code",
		sends_messages: false,
		writes_database: false,
		sees_card_data: false,
	},
];

export function agentById(id: string): AgentRole | undefined {
	return AGENT_ROSTER.find((agent) => agent.id === id);
}
