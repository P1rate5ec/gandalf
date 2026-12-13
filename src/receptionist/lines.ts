/**
 * Fixed lines spoken by code, never by the model. None contains an amount, a date
 * or a promise beyond "someone will call you back".
 */
export const LINES = {
	open_question: "How can I help you today?",
	thanks_named: (name: string) => `Thanks for calling ${name}.`,
	thanks_unnamed: "Thanks for calling.",
	thanks_text_named: (name: string) => `Thanks for contacting ${name}.`,
	thanks_text_unnamed: "Thanks for getting in touch.",
	default_recording_notice: "This call is recorded.",
	emergency_follow_up:
		"I can try to connect you with a person now, or take your details so the team can call you back. Which would you prefer?",
	emergency_follow_up_text:
		"Please send your name and the address so the team can call you back.",
	silence_reprompts: [
		"Sorry, I didn't catch that. What can I do for you?",
		"Are you still there?",
	] as const,
	silence_close: "I'll let you go for now. Please call back any time. Goodbye.",
	limit_close:
		"I'm sorry, I have to end this call now. The team will follow up with you. Goodbye.",
	transfer_failed: "I'm sorry, I couldn't reach anyone right now.",
	tool_round_cap:
		"Let me have someone from the team follow up with you on that.",
	model_turn_lost: "Sorry, I missed that. Could you say it again?",
	llm_fallback_apology:
		"I'm sorry, I'm having some trouble on my end, but I can still take a message.",
	spend_cap_intro: "I can take a message so the team can call you back.",
	spool_apology:
		"I'm sorry, I'm having some trouble with our system, but I can take your details for the team.",
	fallback_ask_name: "Could I have your name, please?",
	fallback_ask_use_caller_id:
		"Is the number you're calling from the best one to reach you?",
	fallback_ask_number: "What's the best number to reach you on?",
	fallback_ask_right_number: "Sorry about that. What's the right number?",
	fallback_read_back: (spoken: string) => `I have ${spoken}. Is that right?`,
	/** The keypad is offered only once an answer was not clear. */
	fallback_unclear_caller_id:
		"Sorry, should we call the number you're calling from? Say yes or press 1, or give me another number.",
	fallback_unclear_number:
		"Sorry, I didn't get the whole number. You can say it again, or key it in and press pound.",
	fallback_unclear_confirm:
		"Sorry, was that a yes or a no? You can also press 1 for yes or 2 for no.",
	fallback_done:
		"Thank you. Someone from the team will call you back. Goodbye.",
	no_payment_details:
		"I'm sorry, I can't take payment details on this line, so I didn't keep that number. The team will arrange payment with you directly.",
	fallback_bounded_close:
		"Thank you. I've noted what you told me for the team. Goodbye.",
	/** L-16: another language. */
	only_english: "I'm sorry, I only speak English.",
	not_that_language: "I'm sorry, I can't help in that language.",
	team_will_call: "I've asked the team to call you back.",
	team_will_call_now: "The team will call you back.",
	key_in_number: "Please key in your phone number, then press pound.",
	send_number: "Please send your phone number.",
	goodbye: "Goodbye.",
	/** Task 11: said before the keypad prompt when the reply could not be checked. */
	reply_not_understood: "Sorry, I didn't catch that.",
	/** SA-4: said once when code handled the turn's input and nothing else was said in it. */
	nothing_said: "Okay. What else can I help you with?",
	/** D-165: the owner's own line, passed on word for word after the speech checks. */
	owner_line: (line: string) => `I have a message from the team: ${line}`,
	owner_line_text: (line: string) => `From the team: ${line}`,
	/** D-165: "I'll call them back now". */
	owner_wrap_up:
		"Thank you. Someone from the team is going to call you back shortly, so I'll let you go now. Goodbye.",
	owner_wrap_up_text:
		"Thank you. Someone from the team will get back to you shortly. This chat is closed now.",
	owner_joined:
		"Someone from the team has joined this chat and will answer you here.",
	owner_left: "The automated assistant will answer you again from here.",
} as const;

/** Code-generated system-event lines. Each starts with "[" (the caller cannot forge one: see history.ts). */
export const EVENTS = {
	emergency_delivered:
		"[system: the emergency safety script was already read to the caller and the team was alerted. Do not assess safety. Do not repeat the script unless the caller describes new danger. Offer a person or take their details.]",
	transfer_failed:
		"[transfer failed: no one answered. Offer to take the caller's details for a callback with request_callback.]",
	silence: "[silence: the caller said nothing]",
	other_language:
		"[system: the caller used or asked for a language this line does not handle. They were told so and the team was asked to call them back. If they go on in a language you were told to speak, help them as usual. Never answer in another language.]",
	keypad_card_removed:
		"[keypad: the caller typed a number that looked like a payment card; it was removed, not stored, and the caller was told payment details cannot be taken on this line. Do not ask for it again.]",
	keypad: (digits: string, outcome: string) =>
		`[keypad: caller pressed ${digits}${outcome === "" ? "" : `; ${outcome}`}]`,
	// Task 10: what the reply check did with the caller's answer to the awaited read-back.
	// `json` is JSON.stringify({ status, code, data }) of the commit result; no reply text.
	action_outcome: (tool: string, json: string) =>
		`[system: the caller agreed; ${tool} was carried out with this result: ${json}. The caller has heard the outcome; do not repeat it.]`,
	action_not_completed: (tool: string, json: string) =>
		`[system: the caller agreed, but ${tool} did NOT go through: ${json}. Nothing was saved or booked. The caller has heard that it did not go through; do not say it succeeded. Offer what the result allows, or take a message.]`,
	read_back_lapsed: (tool: string) =>
		`[system: the ${tool} read-back lapsed; nothing was saved. Propose it again if the caller still wants it.]`,
	declined_by_caller: (tool: string) =>
		`[system: the caller said the ${tool} read-back was wrong; nothing was saved. Ask what to change.]`,
	changed_by_caller: (tool: string) =>
		`[system: the caller corrected the ${tool} read-back; nothing was saved. Call the tool again with the corrected details.]`,
	backchannel: (tool: string) =>
		`[system: the caller made a listening sound while the ${tool} read-back was being said; it decided nothing, and the system said the read-back again.]`,
	unclear_reply: (tool: string) =>
		`[system: the caller's reply did not clearly accept or reject the ${tool} read-back; it is still waiting. Answer the caller; the system will ask again.]`,
	confirmation_closed:
		"[system: the read-back was no longer open (expired or already answered); nothing was saved.]",
	// Task 11: the reply check failed (judge failure or the model-call cap); no reply text.
	reply_not_checked: (tool: string) =>
		`[system: the caller's reply about the ${tool} read-back could not be checked; the caller was asked to press 1 or 2.]`,
	// Task 11 (R2-W2-C6), task 13 (J.5): the caller's words were not checked as an answer to a read-back.
	// BR-1: the caller spoke (or the line dropped) while the turn was still being produced.
	cut_in:
		"[system: the caller cut in before your turn was finished. They heard at most the words shown for it; nothing after them was said, and it did not end or transfer the call. What a tool already did stands. Answer their next words.]",
	nothing_saved:
		"[system: the caller's last words were not taken as an answer to a read-back, so they saved or booked nothing new. Anything confirmed earlier in this call stands. Do not say that this reply saved or booked anything.]",
	// N-1, S-1: the read-back's digits were part of a payment card, or may be (card_withdrawal.ts).
	read_back_withdrawn: (tool: string) =>
		`[system: the ${tool} read-back held digits that may be part of a payment card, so it was withdrawn; nothing of it was saved and the system will not read it again. Do not say or use those digits. Ask the caller for their phone number again if it was in it.]`,
	// D-165: a person from the team spoke through the assistant, or took the chat over.
	owner_line:
		"[system: the line just said was a message from a person on the team, passed on word for word. Do not change it, add to it or promise more than it says.]",
	owner_joined:
		"[system: a person from the team took this chat over and answers it; say nothing until the system says the chat is handed back.]",
	owner_left:
		"[system: the person from the team handed this chat back to you. Answer the customer's next words as usual.]",
	// Task 13 (R2-W2-C1): the read-back was never reported heard, so the system closed it.
	read_back_never_heard: (tool: string) =>
		`[system: the ${tool} read-back could not be confirmed with the caller, so nothing was saved and the system will not read it again. Take a message: tell the caller the team will follow up, and carry on.]`,
} as const;
