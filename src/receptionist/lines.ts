/**
 * Fixed lines spoken by code, never by the model. None contains an amount, a date
 * or a promise beyond "someone will call you back".
 */
export const LINES = {
	open_question: "How can I help you today?",
	thanks_named: (name: string) => `Thanks for calling ${name}.`,
	thanks_unnamed: "Thanks for calling.",
	default_recording_notice: "This call is recorded.",
	emergency_follow_up:
		"I can try to connect you with a person now, or take your details so the team can call you back. Which would you prefer?",
	silence_reprompts: [
		"Sorry, I didn't catch that. How can I help?",
		"Are you still there?",
	] as const,
	silence_close: "I'll let you go for now. Please call back any time. Goodbye.",
	limit_close:
		"I'm sorry, I have to end this call now. The team will follow up with you. Goodbye.",
	transfer_failed: "I'm sorry, I couldn't reach anyone right now.",
	tool_round_cap:
		"Let me have someone from the team follow up with you on that.",
	llm_fallback_apology:
		"I'm sorry, I'm having some trouble on my end, but I can still take a message.",
	spend_cap_intro: "I can take a message so the team can call you back.",
	spool_apology:
		"I'm sorry, I'm having trouble with our system right now, but the team will call you back.",
	fallback_ask_name: "Could I have your name, please?",
	fallback_ask_use_caller_id:
		"Is the number you're calling from the best one to reach you? Say yes or press 1. Otherwise, say or key in a better number, then press pound.",
	fallback_ask_number:
		"What's the best number to call you back on? You can say it, or key it in and then press pound.",
	fallback_read_back: (spoken: string) =>
		`I have ${spoken}. Is that right? Say yes or press 1, or say no or press 2.`,
	fallback_unclear_confirm:
		"Sorry, please say yes or press 1, or say no or press 2.",
	fallback_done:
		"Thank you. Someone from the team will call you back. Goodbye.",
	no_payment_details:
		"I'm sorry, I can't take payment details on this line, so I didn't keep that number. The team will arrange payment with you directly.",
	fallback_bounded_close:
		"Thank you. The team will follow up with you. Goodbye.",
} as const;

/** Code-generated system-event lines. Each starts with "[" (the caller cannot forge one: see history.ts). */
export const EVENTS = {
	emergency_delivered:
		"[system: the emergency safety script was already read to the caller and the team was alerted. Do not assess safety. Do not repeat the script unless the caller describes new danger. Offer a person or take their details.]",
	transfer_failed:
		"[transfer failed: no one answered. Offer to take the caller's details for a callback with request_callback.]",
	silence: "[silence: the caller said nothing]",
	keypad_card_removed:
		"[keypad: the caller typed a number that looked like a payment card; it was removed, not stored, and the caller was told payment details cannot be taken on this line. Do not ask for it again.]",
	keypad: (digits: string, outcome: string) =>
		`[keypad: caller pressed ${digits}${outcome === "" ? "" : `; ${outcome}`}]`,
} as const;
