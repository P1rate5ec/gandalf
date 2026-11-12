/** One inline stylesheet: design tokens first, then components. No external assets. */
export const STYLESHEET = `
:root {
  color-scheme: light dark;
  --paper: #f6f3ec;
  --surface: #fffdf8;
  --ink: #1d1b16;
  --ink-soft: #5d584c;
  --rule: #d9d2c0;
  --accent: #1f4d5c;
  --urgent: #a8261a;
  --urgent-bg: #f8e1dd;
  --open: #8a5a00;
  --open-bg: #f6e8c6;
  --done: #2c6b3f;
  --done-bg: #dcefe0;
  --muted-bg: #ebe6d8;
  --caller-bg: #e4eef1;
  --caller-edge: #1f4d5c;
  --assistant-bg: #fffdf8;
  --assistant-edge: #b5ad98;
  --font-body: system-ui, -apple-system, "Segoe UI", sans-serif;
  --font-display: "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
  --space-1: 0.25rem;
  --space-2: 0.5rem;
  --space-3: 1rem;
  --space-4: 1.5rem;
  --space-5: 2.5rem;
  --radius: 3px;
  --measure: 72rem;
}
@media (prefers-color-scheme: dark) {
  :root {
    --paper: #16181a;
    --surface: #1e2124;
    --ink: #ece8dc;
    --ink-soft: #a9a393;
    --rule: #34393d;
    --accent: #7fc3d6;
    --urgent: #ff8f84;
    --urgent-bg: #43201d;
    --open: #f0c060;
    --open-bg: #3b2f12;
    --done: #8fd3a0;
    --done-bg: #1c3523;
    --muted-bg: #2a2e31;
    --caller-bg: #1b2d33;
    --caller-edge: #7fc3d6;
    --assistant-bg: #1e2124;
    --assistant-edge: #4a4f53;
  }
}
* { box-sizing: border-box; }
html { font-size: 16px; }
body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font: 0.95rem/1.5 var(--font-body);
}
a { color: var(--accent); text-underline-offset: 0.18em; }
a:focus-visible, summary:focus-visible, .scroll:focus-visible {
  outline: 3px solid var(--accent);
  outline-offset: 2px;
  border-radius: var(--radius);
}
.site-header {
  border-bottom: 2px solid var(--ink);
  background: var(--surface);
}
.site-header > div, main, .site-footer {
  max-width: var(--measure);
  margin: 0 auto;
  padding-left: var(--space-3);
  padding-right: var(--space-3);
}
.site-header > div {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-2) var(--space-4);
  padding-top: var(--space-3);
  padding-bottom: var(--space-2);
}
.brand {
  font: 700 1.25rem var(--font-display);
  letter-spacing: 0.01em;
  margin: 0;
}
.brand small {
  font: 500 0.7rem var(--font-body);
  text-transform: uppercase;
  letter-spacing: 0.12em;
  color: var(--ink-soft);
  margin-left: var(--space-2);
}
nav ul { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-3); list-style: none; margin: 0; padding: 0; }
nav a { text-decoration: none; padding: var(--space-1) 0; border-bottom: 2px solid transparent; color: var(--ink); }
nav a:hover { border-bottom-color: var(--rule); }
nav a[aria-current="page"] { border-bottom-color: var(--accent); font-weight: 600; }
main { padding-top: var(--space-4); padding-bottom: var(--space-5); }
h1 { font: 700 1.9rem/1.15 var(--font-display); margin: 0 0 var(--space-3); }
h2 { font: 700 1.2rem/1.2 var(--font-display); margin: var(--space-4) 0 var(--space-2); padding-bottom: var(--space-1); border-bottom: 1px solid var(--rule); }
p { margin: 0 0 var(--space-2); }
.lede { color: var(--ink-soft); max-width: 60ch; }
.note { background: var(--open-bg); color: var(--open); padding: var(--space-2) var(--space-3); border-left: 4px solid var(--open); margin: 0 0 var(--space-3); }
.stats { display: grid; grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr)); gap: var(--space-2); margin: 0 0 var(--space-3); padding: 0; list-style: none; }
.stat { background: var(--surface); border: 1px solid var(--rule); border-top: 3px solid var(--accent); padding: var(--space-2) var(--space-3); }
.stat.is-urgent { border-top-color: var(--urgent); }
.stat b { display: block; font: 700 1.8rem/1.1 var(--font-display); }
.stat span { color: var(--ink-soft); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.06em; }
.scroll { overflow-x: auto; border: 1px solid var(--rule); background: var(--surface); margin-bottom: var(--space-3); }
table { border-collapse: collapse; width: 100%; font-size: 0.88rem; }
caption { text-align: left; padding: var(--space-2) var(--space-3); color: var(--ink-soft); font-size: 0.8rem; }
th, td { text-align: left; vertical-align: top; padding: 0.45rem 0.75rem; border-bottom: 1px solid var(--rule); }
th { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.07em; color: var(--ink-soft); background: var(--muted-bg); white-space: nowrap; }
tbody tr:hover { background: var(--muted-bg); }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
.mono { font-family: var(--font-mono); font-size: 0.82rem; }
.copy { user-select: all; }
.badge { display: inline-block; font-size: 0.7rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; padding: 0.05rem 0.45rem; border-radius: var(--radius); background: var(--muted-bg); color: var(--ink-soft); white-space: nowrap; }
.badge-urgent { background: var(--urgent-bg); color: var(--urgent); }
.badge-open { background: var(--open-bg); color: var(--open); }
.badge-done { background: var(--done-bg); color: var(--done); }
.badge-seeded, .badge-simulated { background: transparent; border: 1px dashed var(--ink-soft); }
dl.facts { display: grid; grid-template-columns: max-content 1fr; gap: var(--space-1) var(--space-3); margin: 0 0 var(--space-3); }
dl.facts dt { color: var(--ink-soft); }
dl.facts dd { margin: 0; overflow-wrap: anywhere; }
.transcript { list-style: none; margin: 0 0 var(--space-3); padding: 0; display: grid; gap: var(--space-2); }
.turn { padding: var(--space-2) var(--space-3); border: 1px solid var(--rule); border-left-width: 5px; max-width: 46rem; overflow-wrap: anywhere; }
.turn-caller { background: var(--caller-bg); border-left-color: var(--caller-edge); }
.turn-assistant { background: var(--assistant-bg); border-left-color: var(--assistant-edge); margin-left: var(--space-4); }
.turn-system { background: var(--muted-bg); border-left-style: dotted; font-style: italic; }
.turn-head { display: flex; flex-wrap: wrap; gap: var(--space-1) var(--space-2); align-items: baseline; font-size: 0.75rem; color: var(--ink-soft); margin-bottom: var(--space-1); }
.turn-head b { color: var(--ink); text-transform: uppercase; letter-spacing: 0.08em; }
.turn p { margin: 0; white-space: pre-wrap; }
.pager { display: flex; gap: var(--space-3); margin-top: var(--space-2); }
.site-footer { color: var(--ink-soft); font-size: 0.78rem; padding-bottom: var(--space-4); }
@media (max-width: 30rem) {
  h1 { font-size: 1.5rem; }
  .turn-assistant { margin-left: var(--space-2); }
  dl.facts { grid-template-columns: 1fr; }
  dl.facts dt { margin-top: var(--space-1); }
}
`;
