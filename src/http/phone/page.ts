import { SCENARIOS } from "./scenarios.js";

const ESCAPES: Readonly<Record<string, string>> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};
const esc = (text: string): string =>
	text.replace(/[&<>"']/g, (c) => ESCAPES[c] as string);

const KEYS: readonly [string, string][] = [
	["1", ""],
	["2", "ABC"],
	["3", "DEF"],
	["4", "GHI"],
	["5", "JKL"],
	["6", "MNO"],
	["7", "PQRS"],
	["8", "TUV"],
	["9", "WXYZ"],
	["*", ""],
	["0", "+"],
	["#", ""],
];

/** The one page. Everything that changes is written by phone.js with textContent, never as HTML. */
export function phonePage(businessName: string): string {
	const name = esc(businessName);
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="dark">
<title>Test phone - ${name}</title>
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/phone.css">
</head>
<body data-state="idle">
<header class="bar">
<p class="brand"><span class="mark" aria-hidden="true"></span><span><b>Nick AI OS</b><small>Test phone · fictional business</small></span></p>
<p class="meta"><span class="pill" id="model">model</span><span class="pill" id="voice">voice</span><a class="pill link" id="inspection" target="_blank" rel="noreferrer" hidden>Open the CRM ↗</a></p>
</header>
<main class="grid">
<section class="card phone" aria-label="Phone">
<p class="eyebrow" id="state">Ready</p>
<h1>${name}</h1>
<p class="sub"><span id="timer">00:00</span><span class="dot">·</span><span id="caller">caller</span></p>
<button class="orb" id="orb" type="button" aria-label="Start the call"><canvas id="ring" width="560" height="560" aria-hidden="true"></canvas><span id="orbtext">Call</span></button>
<p class="live" id="live" aria-live="polite">Press Call, or the space bar, and talk like a customer.</p>
<div class="controls">
<button type="button" id="mute" class="ghost" disabled aria-pressed="false">Mute</button>
<button type="button" id="pad" class="ghost" aria-expanded="false" aria-controls="keys">Keypad</button>
<button type="button" id="hang" class="danger" disabled>Hang up</button>
</div>
<div class="keys" id="keys" hidden>${KEYS.map(
		([key, letters]) =>
			`<button type="button" data-key="${key}" disabled><b>${key}</b><small>${letters}</small></button>`,
	).join("")}</div>
<label class="check"><input type="checkbox" id="withheld"> Call from a withheld number</label>
<div class="transfer" id="transfer" hidden>
<p><b>The receptionist is transferring you.</b> Nothing is dialled here: choose what happens.</p>
<div class="row"><button type="button" class="ghost" data-transfer="connected">A person picks up</button><button type="button" class="ghost" data-transfer="failed">Nobody answers</button></div>
</div>
</section>
<section class="card talk" aria-label="Conversation">
<div class="head"><p class="eyebrow">Conversation</p><p class="stat"><span>Answer starts in</span><b id="lat">-</b></p></div>
<ol class="log" id="log"><li class="empty">The conversation appears here, word for word.</li></ol>
<form class="say" id="say"><input id="words" autocomplete="off" maxlength="2000" placeholder="Or type what the caller says" aria-label="What the caller says" disabled><button class="primary" id="send" disabled>Say it</button></form>
</section>
<aside class="side">
<section class="card record" aria-label="On the record">
<div class="head"><p class="eyebrow">On the record</p><p class="stat"><b id="urgent" class="urgent" hidden>URGENT</b></p></div>
<div id="record"><p class="empty">What the receptionist writes down shows up here while you talk. Only facts the server accepted are listed.</p></div>
</section>
<section class="card plan" aria-label="Test plan">
<div class="head"><p class="eyebrow">Test plan</p><p class="stat"><b id="score">0 / ${SCENARIOS.length}</b><button type="button" class="ghost small" id="copy">Copy results</button></p></div>
<ol class="cases">${SCENARIOS.map(
		(s) =>
			`<li data-case="${esc(s.id)}"><details><summary><span class="tick" aria-hidden="true"></span>${esc(s.title)}</summary><p class="sayit">${esc(s.say)}</p><p class="want"><b>Should happen:</b> ${esc(s.want)}</p><div class="row"><button type="button" class="ghost small" data-mark="pass">Pass</button><button type="button" class="ghost small" data-mark="fail">Fail</button><input class="note" maxlength="400" placeholder="What you saw" aria-label="Note"></div></details></li>`,
	).join("")}</ol>
</section>
</aside>
</main>
<script src="/phone.js" defer></script>
</body>
</html>
`;
}
