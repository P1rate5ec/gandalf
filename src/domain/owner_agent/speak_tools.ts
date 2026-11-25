/**
 * What is said first for a tool, and what each field is called aloud. Only the order and the
 * names: the words of a value come from its type (speak_payload.ts), and a field that is not
 * listed here is still said, after these. A tool that is not listed has the readable generic form.
 */
export type SpokenFields = readonly (readonly [key: string, label: string])[];

const CHANNEL = ["channel", "Sent by"] as const;

export const SPOKEN_TOOLS: Readonly<Record<string, SpokenFields>> =
	Object.freeze({
		// Estimates, change orders, invoices, payments
		estimate_revise: [
			["estimate_id", "It is"],
			["title", "New title"],
			["lines", "Lines"],
			["valid_until", "Valid until"],
			["reopen", "Opens it again"],
			["notes", "Notes to the customer"],
		],
		estimate_step: [
			["estimate_id", "It is"],
			["to", "It becomes"],
			["total_minor", "Total"],
			["number", "Estimate number"],
			["version", "Version"],
		],
		estimate_send: [
			["estimate_id", "It is"],
			["total_minor", "Total"],
			CHANNEL,
			["number", "Estimate number"],
			["version", "Version"],
		],
		estimate_open_job: [["estimate_id", "It is"]],
		change_order_step: [
			["change_order_id", "It is"],
			["to", "It becomes"],
			["total_minor", "Total"],
			["number", "Change order number"],
		],
		change_order_send: [
			["change_order_id", "It is"],
			["total_minor", "Total"],
			CHANNEL,
			["number", "Change order number"],
		],
		invoice_issue: [
			["invoice_id", "It is"],
			["total_minor", "Total"],
			["due_on", "Due"],
			CHANNEL,
			["number", "Invoice number"],
		],
		invoice_void: [
			["invoice_id", "It is"],
			["total_minor", "Total"],
			["number", "Invoice number"],
		],
		invoice_dispute: [
			["invoice_id", "It is"],
			["disputed", "In dispute"],
		],
		payment_record: [
			["invoice_id", "For"],
			["amount", "Received"],
			["method", "By"],
			["received_on", "On"],
			["owner_words", "Your words"],
			["number", "Invoice number"],
		],
		payment_take_back: [["payment_id", "It is"]],
		// Suppliers
		purchase_request_send: [
			["purchase_request_id", "It is"],
			CHANNEL,
			["number", "Request number"],
		],
		purchase_request_close: [
			["purchase_request_id", "It is"],
			["to", "It becomes"],
			["number", "Request number"],
		],
		// Resale
		request_step: [
			["product_request_id", "It is"],
			["step", "Your decision"],
			["hold_until", "Held until"],
		],
		handover_book: [
			["product_request_id", "It is"],
			["kind", "As a"],
			["starts_at", "At"],
		],
		sale_record: [
			["item_id", "Sold"],
			["quantity", "How many"],
			["unit_price_minor", "Price for each"],
			["contact_id", "To"],
			["payment_method", "Paid by"],
			["product_request_id", "For the request"],
			["sold_at", "Sold on"],
			["receipt", "Draft a receipt"],
		],
		return_record: [
			["sale_id", "Of"],
			["quantity", "How many"],
			["refund_minor", "Refund"],
			["reason", "Because"],
		],
		purchase_record: [
			["buy_lead_id", "It is"],
			["quantity", "How many"],
			["unit_cost_minor", "Cost for each"],
			["provenance", "Where it came from"],
			["owner_words", "Your words"],
		],
		buying_limits: [
			["action", "Your decision"],
			["categories", "Limits"],
			["version", "Version"],
		],
		// Messages
		release_message: [
			["queue_id", "It is"],
			["to", "To"],
			["body", "It says"],
		],
		drop_message: [["queue_id", "It is"]],
		use_wording: [
			["trigger_id", "For"],
			["channel", "By"],
			["body", "It says"],
		],
		start_campaign: [
			["trigger_id", "Messages"],
			["audience_count", "People who get one"],
			["campaign_id", "Campaign"],
		],
		// Visits
		book_appointment: [
			["contact_id", "With"],
			["starts_at", "At"],
			["purpose", "For"],
		],
		move_appointment: [
			["appointment_id", "Now it is"],
			["new_starts_at", "It moves to"],
		],
		cancel_appointment: [["appointment_id", "It is"]],
		mark_no_show: [["appointment_id", "It is"]],
		// Switches and policies
		switch_function: [
			["function_name", "Function"],
			["enabled", "Turned on"],
			["function_number", "Function number"],
		],
		use_negotiation_policy: [
			["rules_json", "The rules"],
			["version", "Version"],
		],
		turn_off_negotiation: [["version", "Version"]],
		use_offer_policy: [
			["kind", "For"],
			["amount_minor", "Amount"],
		],
		set_follow_up_setting: [
			["key", "Setting"],
			["value_json", "Its new value"],
		],
		confirm_fact: [
			["path", "Fact"],
			["value_json", "Its new value"],
		],
		// The computer
		computer_task: [
			["task", "Your words"],
			["minutes", "For up to this many minutes"],
		],
		computer_act: [
			["name", "Act"],
			["element", "On"],
			["text", "Typing"],
			["target", "Opening"],
		],
		browser_open: [["url", "Page"]],
		run_command: [
			["command", "Command"],
			["network", "With the internet"],
		],
	});
