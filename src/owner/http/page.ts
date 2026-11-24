/** The owner's page: talk, type, watch, approve, stop. Holds no data until the token is given. */
export function ownerPage(): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="robots" content="noindex, nofollow">
<title>Assistant - Nick AI OS</title>
<link rel="stylesheet" href="/owner.css">
<script src="/owner.js" defer></script>
</head>
<body data-state="locked">
<header><p class="brand"><span class="mark" aria-hidden="true"></span>Nick AI OS <small>Assistant</small></p><p class="meta"><span id="model"></span><span id="voice"></span></p></header>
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
</main>
</body>
</html>
`;
}

export const OWNER_CSS = `
:root { color-scheme: dark; --bg:#07070B; --ink:#121218; --line:rgba(255,255,255,.07); --mist:#A1A1B0; --bone:#F5F5F7; --body:#D0D0D8; --violet:#8B7CFF; --violet-deep:#6D4AFF; --pulse:#E4F57A; --ember:#FB923C; --danger:#F87171; }
* { box-sizing: border-box; }
body { margin: 0; background: radial-gradient(1200px 600px at 50% -10%, rgba(109,74,255,.22), transparent), var(--bg); color: var(--body); font: 16px/1.5 Inter, "SF Pro Text", system-ui, sans-serif; min-height: 100vh; }
header { display: flex; justify-content: space-between; align-items: center; padding: 16px 24px; border-bottom: 1px solid var(--line); }
.brand { margin: 0; color: var(--bone); font-weight: 600; display: flex; gap: 10px; align-items: center; }
.brand small, h2 small, .meta, .hint { color: var(--mist); font-weight: 400; }
.mark { width: 14px; height: 14px; border-radius: 5px; background: linear-gradient(135deg, var(--violet), var(--violet-deep)); }
.meta { margin: 0; display: flex; gap: 12px; font-size: 13px; }
main { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; max-width: 1180px; margin: 0 auto; padding: 24px; }
section { background: var(--ink); border: 1px solid var(--line); border-radius: 18px; padding: 20px; min-width: 0; }
h2 { margin: 0 0 12px; font-size: 15px; color: var(--bone); }
.talk { text-align: center; grid-row: span 2; }
#state { color: var(--bone); min-height: 24px; }
#orb { width: 190px; height: 190px; border-radius: 50%; border: 1px solid rgba(139,124,255,.5); font: inherit; font-size: 20px; color: var(--bone); background: radial-gradient(circle at 35% 30%, rgba(139,124,255,.55), rgba(109,74,255,.12)); cursor: pointer; transition: box-shadow .2s; }
body[data-state=listening] #orb, body[data-state=hearing] #orb { border-color: var(--pulse); box-shadow: 0 0 0 10px rgba(228,245,122,.08); }
body[data-state=speaking] #orb { box-shadow: 0 0 0 14px rgba(139,124,255,.14); }
button:disabled { opacity: .45; cursor: default; }
#live { min-height: 48px; color: var(--mist); overflow-wrap: anywhere; }
form { display: flex; gap: 8px; }
input { flex: 1; min-width: 0; background: var(--bg); color: var(--bone); border: 1px solid var(--line); border-radius: 12px; padding: 11px 14px; font: inherit; }
button { font: inherit; border-radius: 999px; border: 1px solid transparent; padding: 10px 18px; cursor: pointer; background: var(--violet-deep); color: var(--bone); }
button.quiet { background: transparent; border-color: var(--line); color: var(--body); }
button:focus-visible, input:focus-visible { outline: 2px solid var(--violet); outline-offset: 2px; }
#control { color: var(--pulse); min-height: 24px; overflow-wrap: anywhere; }
#stop { width: 100%; margin-top: 16px; padding: 18px; font-size: 22px; font-weight: 700; letter-spacing: .08em; background: rgba(248,113,113,.14); border-color: var(--danger); color: var(--danger); }
.row { display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; margin-top: 12px; }
#drivers { list-style: none; padding: 0; margin: 20px 0 0; font-size: 13px; color: var(--mist); text-align: left; }
#drivers b { color: var(--body); } .on { color: var(--pulse); } .off { color: var(--mist); } .simulated { color: var(--ember); }
.card { border: 1px solid rgba(251,146,60,.35); background: rgba(251,146,60,.06); border-radius: 14px; padding: 14px; margin-bottom: 10px; }
.card p { margin: 0 0 8px; } pre { white-space: pre-wrap; overflow-wrap: anywhere; background: var(--bg); border-radius: 10px; padding: 10px; font: 12px/1.5 "SF Mono", ui-monospace, monospace; max-height: 360px; overflow: auto; margin: 0 0 8px; }
ol { list-style: none; margin: 0; padding: 0; max-height: 420px; overflow: auto; }
#log li { padding: 8px 0; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; } #log b { color: var(--violet); font-weight: 500; margin-right: 8px; } #log .you b { color: var(--pulse); }
#steps li { font-size: 13px; padding: 6px 0; border-bottom: 1px solid var(--line); overflow-wrap: anywhere; } #steps b { color: var(--bone); font-weight: 500; }
.empty { color: var(--mist); margin: 0; }
@media (max-width: 760px) { main { grid-template-columns: minmax(0, 1fr); padding: 16px; } }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
`;
