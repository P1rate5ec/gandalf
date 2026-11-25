import type { DueFunction, DueView } from "./due_app.js";

const LABEL = "SIMULATED, NOT SENT";

const esc = (value: string | number): string =>
	String(value)
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");

function form(
	path: string,
	label: string,
	field?: readonly [name: string, value: string],
): string {
	const hidden =
		field === undefined
			? ""
			: `<input type="hidden" name="${esc(field[0])}" value="${esc(field[1])}">`;
	return `<form method="post" action="${esc(path)}">${hidden}<button type="submit">${esc(label)}</button></form>`;
}

const STATES: Readonly<Record<DueFunction["state"], string>> = {
	simulated: LABEL,
	owner_task: "owner task raised",
	inbound: "answered on a call",
	waiting: "waiting",
};

const STEPS: readonly (readonly [label: string, minutes: number])[] = [
	["10 minutes", 10],
	["1 hour", 60],
	["1 day", 1440],
	["1 week", 10_080],
	["30 days", 43_200],
];

function functionRow(f: DueFunction): string {
	const waiting =
		f.waiting_for === null
			? ""
			: `<small>waiting for: ${esc(f.waiting_for)}</small>`;
	const turn = form(
		`/functions/${f.number}/turn`,
		f.switch_on ? "Turn off" : "Turn on",
		["to", f.switch_on ? "off" : "on"],
	);
	const attempt = form(`/functions/${f.number}/try`, "Try");
	return `<tr><td>${esc(f.number)}</td><td>${esc(f.name)}</td><td>${esc(STATES[f.state])}${waiting}</td><td>${f.switch_on ? "on" : "off"}</td><td class="acts">${attempt}${turn}</td></tr>`;
}

const CAPS: Readonly<Record<string, string>> = {
	cross_function:
		"this person already got a message from another function in the last 24 hours, and one person gets one a day across all functions",
	per_contact_per_day:
		"this person already got this follow-up in the last 24 hours",
	per_trigger_per_day:
		"this follow-up has gone out as often as its own limit for 24 hours allows",
};

/** What the engine's reason says, in words; one with no words of its own is shown as it is. */
export function refusalWords(reason: string): string {
	const [code, cap = ""] = reason.split(": ");
	if (code === "review_request_within_a_day")
		return `A rule, not a fault: this person was asked for a review in the last 24 hours (functions 3, 9, 20 and 28), and the referral message keeps a day's distance from it. Turn the review functions off and try again, or move the clock forward a day and run what is due. (${reason})`;
	if (code !== "cap_reached") return reason;
	const why = Object.hasOwn(CAPS, cap)
		? CAPS[cap]
		: "a limit on messages in 24 hours is reached";
	return `A daily limit, not a fault: ${why}. Turn the other functions off and try again, or move the clock forward a day and run what is due. (${reason})`;
}

const CONSENT: Readonly<Record<DueView["visits"][number]["consent"], string>> =
	{
		none: "no consent on record: nothing is written to them",
		recorded: "consent on record",
		no_address: "no number or email on file to write to",
	};

/** No script: every control is a form on this page. */
export function duePage(view: DueView, timezone: string, said: string): string {
	const time = new Intl.DateTimeFormat("en-CA", {
		timeZone: timezone,
		dateStyle: "medium",
		timeStyle: "long",
	});
	const rows = view.functions.map(functionRow).join("");
	const messages = view.outbox
		.map(
			(m) =>
				`<li><b>${LABEL}</b> <span>function ${esc(m.function_number ?? "-")}, ${esc(m.trigger_id)}, ${esc(m.channel)} to ${esc(m.to)}, ${esc(time.format(m.at))}</span><p>${esc(m.body)}</p></li>`,
		)
		.join("");
	const steps = STEPS.map(([label, minutes]) =>
		form("/advance", `Forward ${label}`, ["minutes", String(minutes)]),
	).join("");
	const ahead =
		view.ahead_minutes === 0
			? ""
			: ` (${esc(view.ahead_minutes)} minutes ahead)`;
	const note =
		said === "" ? "" : `<p class="said" role="status">${esc(said)}</p>`;
	const outbox =
		messages === ""
			? "<p>Nothing has been simulated yet.</p>"
			: `<ul>${messages}</ul>`;
	const visits = view.visits
		.map(
			(v) =>
				`<li><span>${esc(v.who)}, ${esc(time.format(v.starts_at))}: ${CONSENT[v.consent]}</span>${v.consent === "none" ? form(`/visits/${v.id}/consent`, "Record a FICTIONAL consent (test drive only)") : ""}</li>`,
		)
		.join("");
	const coming =
		visits === "" ? "<p>No visit is booked.</p>" : `<ul>${visits}</ul>`;
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Follow-ups (simulated)</title><link rel="stylesheet" href="/due.css"></head><body><main><h1>Follow-ups: what is due</h1><p class="note">Every message here is ${LABEL}. It is a row in this test drive's database; times are in ${esc(timezone)}; no provider is connected. The people of "Try" are fictional.</p><p>The engine's clock: <b>${esc(time.format(view.now))}</b>${ahead}</p>${note}<div class="acts">${steps}${form("/run", "Run what is due now")}</div><h2>Outbox</h2>${outbox}<h2>Visits to come</h2><p class="note">Nothing asks a caller for consent to reminders: that is not decided. To try a reminder of a visit booked on a call, record a made-up consent here. It is FICTIONAL, covers messages about that visit only, and exists only in this test drive.</p>${coming}<h2>The 30 functions</h2><div class="wide"><table><thead><tr><th scope="col">No.</th><th scope="col">Function</th><th scope="col">State</th><th scope="col">Switch</th><th scope="col">Do</th></tr></thead><tbody>${rows}</tbody></table></div></main></body></html>`;
}

export const DUE_CSS = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:#07070B;color:#D0D0D8;font:15px/1.5 Inter,system-ui,-apple-system,sans-serif}
main{max-width:1080px;margin:0 auto;padding:24px 16px}
h1,h2,b{color:#F5F5F7}
h1{font-size:24px}h2{font-size:17px;margin-top:32px}
.note{border:1px solid #FB923C;border-radius:10px;padding:10px 14px;color:#FFD1A6}
.said{border-left:3px solid #8B7CFF;padding-left:12px;color:#F5F5F7}
.acts{display:flex;flex-wrap:wrap;gap:8px}
form{margin:0}
button{font:inherit;color:#F5F5F7;background:#1C1C24;border:1px solid #2A2A36;border-radius:10px;padding:7px 14px;cursor:pointer}
button:hover{background:#2A2A36}
:focus-visible{outline:2px solid #8B7CFF;outline-offset:2px}
ul{list-style:none;padding:0}
li{border:1px solid #2A2A36;border-radius:10px;padding:12px 14px;margin-bottom:8px}
li b{color:#FB923C;font-size:12px}li span{color:#A1A1B0;font-size:13px}li p{margin:6px 0 0;color:#F5F5F7}
.wide{overflow-x:auto}
table{border-collapse:collapse;width:100%}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #1C1C24;vertical-align:top}
th{color:#A1A1B0;font-size:12px}
small{display:block;color:#A1A1B0}
`;
