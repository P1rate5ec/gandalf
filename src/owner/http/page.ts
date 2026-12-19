import { BASE_CSS } from "../../domain/design/base.js";
import { tokensCss } from "../../domain/design/tokens.js";

/** The owner's page: talk, type, watch, approve, stop. Holds no data until the token is given. */
export function ownerPage(): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex, nofollow">
<title>Assistant - Gandalf</title>
<link rel="stylesheet" href="/owner.css">
<script src="/owner.js" defer></script>
</head>
<body data-state="locked">
<header><p class="brand">Gandalf <small>Assistant</small></p><p class="meta"><span id="model"></span><span id="voice"></span></p></header>
<main>
<section class="talk" aria-label="Talk">
<p id="state" role="status">Open this page from the link the test drive gives you.</p>
<button id="orb" type="button" disabled>Talk</button>
<p id="live" aria-live="polite"></p>
<form id="say"><input id="words" autocomplete="off" maxlength="8000" placeholder="Or type a task" aria-label="Task" disabled><button id="send" disabled>Send</button></form>
<p id="control" role="status"></p>
<button id="stop" type="button" disabled>STOP</button>
<div class="row"><button id="fresh" type="button" class="quiet" disabled>New conversation</button></div>
<ul id="drivers" aria-label="What is on"></ul>
</section>
<section aria-label="Waiting for you"><h2>Waiting for you</h2><div id="waiting"><p class="empty">Nothing is waiting.</p></div></section>
<section aria-label="Conversation"><h2>Conversation</h2><ol id="log"></ol></section>
<section aria-label="Steps"><h2>Steps <small id="task"></small></h2><p id="agents" class="hint"></p><ol id="steps"></ol></section>
<section id="phone" aria-label="Your phone" hidden><h2>Your phone</h2><p class="hint">Pair the Gandalf app on your phone with this computer. The code works once, for 10 minutes.</p><button id="pair" type="button" class="quiet" disabled>Pair a phone</button><div id="pairing" aria-live="polite"></div></section>
</main>
</body>
</html>
`;
}

/** The shared tokens and sheet, then what only this page has. STOP is its largest control. */
export const OWNER_CSS = `${tokensCss()}${BASE_CSS}
header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--spacing-1) var(--spacing-4);
  padding: var(--spacing-4) max(var(--spacing-6), env(safe-area-inset-left, 0px));
  border-bottom: var(--border-width) solid var(--color-border-emphasized);
}
.brand { font-size: var(--font-size-lg); font-weight: var(--font-weight-semibold); }
.brand small { margin-left: var(--spacing-2); }
.brand small, h2 small, .meta, .hint, .empty { color: var(--color-text-secondary); font-weight: var(--font-weight-normal); }
.meta { display: flex; flex-wrap: wrap; gap: var(--spacing-3); font-size: var(--font-size-sm); }
main {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 6fr);
  align-items: start;
  gap: var(--spacing-5);
  max-width: 70rem;
  margin: 0 auto;
  padding: var(--spacing-6);
}
section {
  min-width: 0;
  padding: var(--spacing-5);
  background: var(--color-background-surface);
  border: var(--border-width) solid var(--color-border-emphasized);
  border-radius: var(--radius-container);
}
h2 { margin-bottom: var(--spacing-3); }
.talk { grid-row: span 3; display: grid; justify-items: center; gap: var(--spacing-4); text-align: center; }
#state { min-height: 1.5em; font-size: var(--font-size-lg); font-weight: var(--font-weight-medium); }
#orb {
  width: 8.5rem;
  height: 8.5rem;
  border-color: var(--control-border);
  border-radius: var(--radius-full);
  font-size: var(--font-size-lg);
}
#orb:focus-visible { border-radius: var(--radius-full); }
body[data-state=listening] #orb, body[data-state=hearing] #orb { border-color: var(--color-accent); box-shadow: 0 0 0 var(--spacing-1) var(--color-background-gray); }
body[data-state=speaking] #orb { background: var(--color-background-gray); border-color: var(--color-accent); color: var(--color-text-gray); }
#live { color: var(--color-text-secondary); overflow-wrap: anywhere; }
#live:empty, #control:empty, #drivers:empty, #pairing:empty { display: none; }
#pairing { display: grid; justify-items: center; gap: var(--spacing-2); margin-top: var(--spacing-4); text-align: center; }
#pairing svg { width: min(16rem, 100%); height: auto; border-radius: var(--radius-container); }
#pairing .code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-size-xl); font-weight: var(--font-weight-bold); letter-spacing: 0.08em; }
#pairing .address { overflow-wrap: anywhere; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-size-sm); }
#log:empty::before { content: "Nothing said yet."; }
#steps:empty::before { content: "No steps yet."; }
#log:empty::before, #steps:empty::before { display: block; color: var(--color-text-secondary); }
form { display: flex; gap: var(--spacing-2); width: 100%; }
form button { flex: none; }
#control { overflow-wrap: anywhere; font-weight: var(--font-weight-medium); }
#stop {
  width: 100%;
  min-height: var(--spacing-12);
  padding: var(--spacing-4);
  border: 2px solid var(--color-error);
  color: var(--color-text-error);
  font-size: var(--font-size-xl);
  font-weight: var(--font-weight-bold);
  letter-spacing: 0.04em;
}
#stop:active { background: var(--color-error-muted); color: var(--color-on-error-muted); }
#stop:disabled { border-color: var(--color-border-emphasized); color: var(--color-text-disabled); }
.row { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--spacing-2); }
.card .row { justify-content: flex-start; }
button.quiet { background: transparent; }
#drivers { list-style: none; width: 100%; margin: 0; padding: var(--spacing-3) 0 0; border-top: var(--border-width) solid var(--color-border); text-align: left; font-size: var(--font-size-sm); color: var(--color-text-secondary); }
#drivers li { padding: var(--spacing-1) 0; overflow-wrap: anywhere; }
#drivers b { color: var(--color-text-primary); }
.on, .off, .simulated { padding: 0 var(--spacing-2); border-radius: var(--radius-full); background: var(--color-background-gray); color: var(--color-text-gray); }
.on { background: var(--color-success-muted); color: var(--color-on-success-muted); }
.simulated { background: var(--color-warning-muted); color: var(--color-on-warning-muted); }
.card { display: grid; gap: var(--spacing-3); padding: var(--spacing-4); }
.card + .card { margin-top: var(--spacing-3); }
.card p { overflow-wrap: anywhere; }
.card .hint { font-size: var(--font-size-sm); }
.card button { background: var(--color-accent); border-color: var(--color-accent); color: var(--color-on-accent); }
.card button.quiet { background: transparent; border-color: var(--control-border); color: var(--color-text-primary); }
pre {
  max-height: 22rem;
  margin: 0;
  padding: var(--spacing-3);
  overflow: auto;
  border-radius: var(--radius-element);
  background: var(--color-background-gray);
  color: var(--color-text-gray);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
ol { list-style: none; max-height: 26rem; margin: 0; padding: 0; overflow: auto; }
ol li { padding: var(--spacing-2) 0; overflow-wrap: anywhere; }
ol li + li { border-top: var(--border-width) solid var(--color-border); }
#log b { display: block; color: var(--color-text-secondary); font-size: var(--font-size-sm); font-weight: var(--font-weight-medium); }
#steps li { font-size: var(--font-size-sm); }
#agents:empty { display: none; }
@media (width < 768px) {
  main { grid-template-columns: minmax(0, 1fr); gap: var(--spacing-4); padding: var(--spacing-4) var(--spacing-4) calc(var(--spacing-6) + env(safe-area-inset-bottom, 0px)); }
  header { padding: var(--spacing-3) var(--spacing-4); }
  section { padding: var(--spacing-4); }
}
`;
