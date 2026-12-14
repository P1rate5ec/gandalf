/*
 * The look: a drawing sheet. Light is ink on drafting paper, dark is a blueprint. Section
 * headings are drawn as dimension lines and the footer is the sheet's title block. Colours are
 * tokens so that a test can check every pair's contrast in both schemes.
 */

export const TOKENS = {
	light: {
		paper: "#f5f2e9",
		sheet: "#fffdf7",
		grid: "#e9e3d3",
		ink: "#14222f",
		muted: "#4a5966",
		line: "#7c8790",
		accent: "#963a08",
		button: "#14222f",
		"button-ink": "#fffdf7",
		good: "#1d5c38",
		warn: "#8a1c1c",
		"warn-bg": "#fbeae6",
	},
	dark: {
		paper: "#0c2440",
		sheet: "#12304f",
		grid: "#163758",
		ink: "#eef5fb",
		muted: "#b3c8db",
		line: "#7f9cb8",
		accent: "#ffbd85",
		button: "#ffbd85",
		"button-ink": "#0c2440",
		good: "#a6e3bd",
		warn: "#ffc9c0",
		"warn-bg": "#4a1f26",
	},
} as const;

const vars = (tokens: Readonly<Record<string, string>>): string =>
	Object.entries(tokens)
		.map(([name, value]) => `--${name}:${value};`)
		.join("");

export const SITE_CSS = `
:root{color-scheme:light dark;${vars(TOKENS.light)}
--text:"Avenir Next","Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
--draft:"Avenir Next Condensed","Roboto Condensed","Arial Narrow","Helvetica Neue",Arial,sans-serif}
@media (prefers-color-scheme:dark){:root{${vars(TOKENS.dark)}}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background-color:var(--paper);background-image:linear-gradient(var(--grid) 1px,transparent 1px),linear-gradient(90deg,var(--grid) 1px,transparent 1px);background-size:28px 28px;color:var(--ink);font:1.0625rem/1.6 var(--text)}
a{color:var(--accent);text-underline-offset:.18em}
a:hover{text-decoration-thickness:2px}
:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
.skip{position:absolute;left:-999px;top:0;background:var(--button);color:var(--button-ink);padding:.75rem 1rem;z-index:10}
.skip:focus{left:0}
.wrap{max-width:66rem;margin:0 auto;padding:0 1.25rem}
h1,h2,h3{font-family:var(--draft);line-height:1.08;margin:0;text-wrap:balance}
h1{font-size:clamp(2.2rem,7vw,4.25rem);font-weight:700;letter-spacing:-.01em}
h2{font-size:1.6rem;font-weight:700}
h3{font-size:1.25rem;font-weight:700}
p{margin:.6rem 0;max-width:62ch;text-wrap:pretty}
.lede{font-size:1.25rem;line-height:1.5}
.muted{color:var(--muted)}
.top{border-bottom:2px solid var(--ink);background:var(--paper)}
.top .wrap{display:flex;flex-wrap:wrap;gap:.35rem 1.75rem;align-items:baseline;padding-top:.9rem;padding-bottom:.9rem}
.mark{font-family:var(--draft);font-weight:700;font-size:1.35rem;color:var(--ink);text-decoration:none;margin-right:auto}
.top ul{display:flex;flex-wrap:wrap;gap:.1rem 1.15rem;list-style:none;margin:0;padding:0}
.top li a{display:inline-block;padding:.5rem 0;color:var(--ink);text-decoration:none;border-bottom:3px solid transparent}
.top li a:hover{border-color:var(--line)}
.top li a[aria-current]{border-color:var(--accent)}
.hero{display:grid;gap:2rem;padding:3rem 0 2.5rem;align-items:end}
@media (min-width:52rem){.hero{grid-template-columns:1.1fr .9fr;padding:4.5rem 0 3.5rem}}
.frame{width:100%;height:auto;color:var(--ink)}
.frame .thin{stroke:var(--line)}
.frame .dim{stroke:var(--accent)}
.actions{display:flex;flex-wrap:wrap;gap:.75rem;margin:1.5rem 0 0}
.btn,button{font:inherit;font-weight:600;display:inline-block;min-height:3rem;padding:.65rem 1.35rem;border:2px solid var(--button);background:var(--button);color:var(--button-ink);text-decoration:none;cursor:pointer;border-radius:2px}
.btn.plain,button.plain{background:transparent;color:var(--ink);border-color:var(--ink)}
.btn:hover,button:hover{filter:contrast(1.15)}
section{padding:1.75rem 0}
.dimension{display:flex;align-items:center;gap:1rem;margin-bottom:1.1rem}
.dimension::after{content:"";flex:1;height:11px;border-left:1px solid var(--line);border-right:1px solid var(--line);background:linear-gradient(var(--line),var(--line)) center/100% 1px no-repeat}
.sheet{background:var(--sheet);border:1px solid var(--line);padding:1.25rem}
.rows{list-style:none;margin:0;padding:0;border-top:2px solid var(--ink)}
.rows>li{display:grid;gap:.15rem 1.5rem;padding:1rem 0;border-bottom:1px solid var(--line)}
@media (min-width:40rem){.rows>li{grid-template-columns:14rem 1fr}}
.rows p{margin:0}
.areas{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:.25rem 1.5rem;font-family:var(--draft);font-size:1.4rem;font-weight:600}
table{border-collapse:collapse;width:100%}
caption{text-align:left;font-weight:600;padding-bottom:.4rem}
th,td{text-align:left;padding:.6rem .75rem .6rem 0;border-bottom:1px solid var(--line);vertical-align:top}
thead th{border-bottom:2px solid var(--ink)}
.num{text-align:right;font-variant-numeric:tabular-nums;padding-right:0}
.scroll{overflow-x:auto}
form{max-width:40rem}
fieldset{border:0;margin:0 0 1.25rem;padding:0;min-width:0}
legend{font-family:var(--draft);font-weight:700;font-size:1.25rem;padding:0;margin-bottom:.5rem}
.field{margin:0 0 1.15rem}
label{display:block;font-weight:600}
.hint{display:block;color:var(--muted);font-size:.95rem;font-weight:400;margin:.05rem 0 .3rem}
input[type=text],input[type=tel],input[type=email],input[type=file],textarea,select{font:inherit;width:100%;min-height:3rem;padding:.55rem .7rem;color:var(--ink);background:var(--sheet);border:1px solid var(--line);border-radius:2px}
textarea{min-height:8rem;resize:vertical}
[aria-invalid=true]{border:2px solid var(--warn)}
.error{display:block;color:var(--warn);font-weight:600;margin-top:.25rem}
.notice{border-left:6px solid var(--accent);background:var(--sheet);padding:.9rem 1.1rem;margin:0 0 1.5rem}
.notice.bad{border-color:var(--warn);background:var(--warn-bg);color:var(--ink)}
.notice p{margin:.25rem 0}
.notice ul{margin:.25rem 0;padding-left:1.2rem}
.notice.good{border-color:var(--accent)}
.terms{white-space:pre-wrap;overflow-wrap:anywhere}
label.check{display:flex;gap:.6rem;align-items:flex-start;font-weight:400}
label.check input{width:1.4rem;height:1.4rem;margin-top:.1rem;flex:none}
.decoy{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.slots{display:grid;gap:.5rem;grid-template-columns:repeat(auto-fill,minmax(8.5rem,1fr))}
.slot{position:relative}
.slot input{position:absolute;opacity:0;inset:0;width:100%;height:100%;cursor:pointer;margin:0}
.slot span{display:block;text-align:center;min-height:3rem;padding:.65rem;border:1px solid var(--line);background:var(--sheet);border-radius:2px}
.slot input:checked+span{background:var(--button);color:var(--button-ink);border-color:var(--button);font-weight:600}
.slot input:focus-visible+span{outline:3px solid var(--accent);outline-offset:3px}
.readback{background:var(--sheet);border:2px solid var(--ink);padding:1.25rem;margin:0 0 1.25rem}
dl{display:grid;gap:.15rem 1.5rem;margin:0}
@media (min-width:40rem){dl{grid-template-columns:max-content 1fr}}
dt{font-weight:600}
dd{margin:0 0 .6rem;overflow-wrap:anywhere}
.number{font-family:var(--draft);font-size:2.6rem;font-weight:700;letter-spacing:.06em;font-variant-numeric:tabular-nums}
.title-block{margin-top:3rem;border-top:2px solid var(--ink);background:var(--paper)}
.title-block .wrap{padding-top:1.25rem;padding-bottom:5.5rem;display:grid;gap:1.25rem}
@media (min-width:52rem){.title-block .wrap{grid-template-columns:1.4fr 1fr 1fr}.title-block .wrap>div+div{border-left:1px solid var(--line);padding-left:1.25rem}}
.title-block p{margin:.15rem 0}
.chat-open{position:fixed;right:1rem;bottom:1rem;z-index:5;background:var(--button);color:var(--button-ink);border:2px solid var(--button);min-height:3rem;padding:.6rem 1.1rem;font-weight:600;text-decoration:none;border-radius:2px}
.chat{background:var(--sheet);border:2px solid var(--ink);display:flex;flex-direction:column}
.chat.float{position:fixed;right:1rem;bottom:1rem;z-index:6;width:min(24rem,calc(100vw - 2rem));height:min(34rem,calc(100dvh - 2rem))}
.chat.page{height:min(38rem,75dvh);max-width:44rem}
.chat header{display:flex;justify-content:space-between;gap:1rem;align-items:center;padding:.6rem 1rem;border-bottom:1px solid var(--line)}
.chat header button{min-height:2.75rem;padding:.3rem .8rem}
.chat h2{font-size:1.2rem}
.chat .said{flex:1;overflow-y:auto;list-style:none;margin:0;padding:1rem;display:flex;flex-direction:column;gap:.75rem}
.chat .said li{max-width:88%;padding:.6rem .8rem;border:1px solid var(--line);white-space:pre-wrap;overflow-wrap:anywhere}
.chat .said .you{align-self:flex-end;background:var(--button);color:var(--button-ink);border-color:var(--button)}
.chat .said .note{border:0;padding:0;color:var(--muted);max-width:100%}
.chat form{display:flex;gap:.5rem;padding:.75rem;border-top:1px solid var(--line);max-width:none}
.chat form input{flex:1;min-width:0}
[hidden]{display:none!important}
@media (prefers-reduced-motion:no-preference){.btn,button{transition:filter .15s}}
@media print{.chat-open,.top ul{display:none}body{background:none}}
`;

/** The tab icon: two studs and a plate. */
export const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#0c2440"/><path d="M6 8h20v3H6zM6 24h20v3H6zM8 11h3v13H8zM21 11h3v13h-3zM14.5 11h3v13h-3z" fill="#ffbd85"/></svg>`;
