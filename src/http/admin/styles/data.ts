/** Data layer: tables (sticky mono header, hairline rows), feed rows, definition-list facts. */
export const DATA_CSS = `
/* ── Tables: airy rows, hairlines, sticky mono header inside the scroll region ── */
.table-panel { overflow: hidden; }
.scroll { overflow: auto; max-height: min(72vh, 760px); overscroll-behavior: contain; }
table {
  width: 100%;
  min-width: 560px;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 13.5px;
  line-height: 1.5;
}
caption {
  caption-side: top;
  padding: var(--s-4) var(--s-5) var(--s-3);
  color: var(--mist);
  font: 500 10.5px/1.3 var(--font-mono);
  letter-spacing: 0.18em;
  text-align: left;
  text-transform: uppercase;
}
caption .count { margin-left: var(--s-3); color: var(--bone-2); letter-spacing: 0.12em; }
caption .count::before { content: "·"; margin-right: var(--s-3); color: var(--mist); }
thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  padding: 10px var(--s-3);
  background: var(--head-bar);
  border-top: 1px solid var(--line-1);
  border-bottom: 1px solid var(--line-1);
  color: var(--mist);
  font: 500 10px/1.3 var(--font-mono);
  letter-spacing: 0.15em;
  text-align: left;
  text-transform: uppercase;
  white-space: nowrap;
}
tbody td {
  position: relative;
  padding: var(--s-3);
  border-bottom: 1px solid var(--line-soft);
  color: var(--body);
  vertical-align: top;
  transition: background 0.2s ease;
}
/* A word breaks only when it alone is longer than its box (see .cell-text). */
td { overflow-wrap: break-word; unicode-bidi: isolate; }
th .th-sub { display: block; margin-top: 2px; color: var(--mist); }
th:first-child, td:first-child { padding-left: var(--s-5); }
th:last-child, td:last-child { padding-right: var(--s-5); }
tbody tr:last-child td { border-bottom: 0; }
tbody tr:hover td { background: var(--row-hover); }
tbody td:first-child::after {
  content: "";
  position: absolute;
  left: 0;
  top: 9px;
  bottom: 9px;
  width: 2px;
  border-radius: 0 2px 2px 0;
  background: var(--pulse);
  box-shadow: var(--glow-pulse);
  transform: scaleY(0);
  transition: transform 0.35s var(--ease);
}
tbody tr:hover td:first-child::after { transform: scaleY(1); }
tbody tr.is-urgent td:first-child::after { transform: scaleY(1); background: var(--danger); box-shadow: 0 0 10px rgba(248, 113, 113, 0.6); }
tbody tr.is-deleted td { color: var(--mist); }

/* ── Column types: tokens hug their content and never wrap; free text gets a clamped box ── */
th.c-time, th.c-id, th.c-contact, th.c-status, th.c-num, th.c-flags, th.c-code { width: 1%; }
th.c-name, th.c-label, th.c-text, th.c-wide { width: auto; }
td.when, td.num, td.mono, td.copy, td.status { white-space: nowrap; }
td.c-name { --cell-min: 12ch; --cell-max: 26ch; }
td.c-label { --cell-min: 10ch; --cell-max: 22ch; }
td.c-text { --cell-min: 10ch; --cell-max: 30ch; }
td.c-wide { --cell-min: 16ch; --cell-max: 62ch; }
.cell-text {
  display: block;
  min-width: var(--cell-min, 10ch);
  max-width: var(--cell-max, 40ch);
  overflow-wrap: break-word;
}
.cell-main { display: block; color: var(--bone-2); }
td.strong .cell-main { color: var(--bone); font-weight: 520; }
.cell-sub { display: block; margin-top: 2px; color: var(--mist); font-size: 12.5px; }
td.when .cell-sub, td.num .cell-sub { font-size: 12px; }
td.status .pill, td.flags .pill { display: flex; width: max-content; margin: 0 0 5px; }
td.status .pill:last-child, td.flags .pill:last-child { margin-bottom: 0; }
td.status .cell-sub { margin-top: 0; }
td.strong, td.strong a, .cell-main b, .cell-main b a { color: var(--bone); font-weight: 520; }
td a { text-decoration-color: rgba(255, 255, 255, 0.16); }
td a:hover { text-decoration-color: var(--pulse); }
td.when, th.when, dd.when { font-family: var(--font-mono); font-size: 12.5px; letter-spacing: 0; }
td.when, dd.when { white-space: nowrap; }
td.when { color: var(--bone-2); }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
td.num { font-family: var(--font-mono); font-size: 13px; color: var(--bone); }
td.mono { font-family: var(--font-mono); font-size: 12.5px; color: var(--bone-2); }
td.copy { font-size: 11.5px; color: var(--mist); letter-spacing: 0.01em; }
td.copy:hover { color: var(--bone); }
.chip {
  display: inline-block;
  margin-left: 4px;
  padding: 0 6px;
  border: 1px solid var(--line-1);
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.025);
  color: var(--mist);
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
}

/* ── Phone width: each row is a card, each value under its own small label ── */
@media (max-width: 760px) {
  .table-panel { overflow: visible; background: none; border: 0; box-shadow: none; }
  .table-panel .scroll { overflow: visible; max-height: none; }
  .table-panel table { display: block; min-width: 0; }
  .table-panel caption { display: block; padding: 0 2px var(--s-3); }
  .table-panel thead {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .table-panel tbody { display: grid; gap: var(--s-2); }
  .table-panel tr {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: var(--s-3) var(--s-3);
    padding: var(--s-4);
    background: var(--glass);
    border: 1px solid var(--line-1);
    border-radius: var(--r-md);
    box-shadow: var(--elev-1);
  }
  .table-panel td { display: block; grid-column: 1 / -1; min-width: 0; padding: 0; border: 0; }
  .table-panel td:first-child { grid-column: 1; grid-row: 1; padding-left: 0; }
  .table-panel td:last-child { padding-right: 0; }
  .table-panel td.status { grid-column: 2; grid-row: 1; justify-self: end; text-align: right; }
  .table-panel td.status .pill { margin-left: auto; }
  .table-panel td.mono, .table-panel td.copy { white-space: normal; word-break: break-all; }
  .table-panel td[data-label]::before, .table-panel td.copy:not([data-label])::before {
    content: attr(data-label);
    display: block;
    margin-bottom: 3px;
    color: var(--mist);
    font: 500 9.5px/1.4 var(--font-mono);
    letter-spacing: 0.14em;
    text-transform: uppercase;
    white-space: nowrap;
  }
  /* The one pinned cell (contact id) carries no attribute; its label is written here. */
  .table-panel td.copy:not([data-label])::before { content: "Contact id"; }
  .table-panel td:first-child::after { display: none; }
  .table-panel tbody tr:hover td { background: none; }
  .table-panel tr.is-urgent { border-color: var(--line-danger); box-shadow: inset 3px 0 0 var(--danger), var(--elev-1); }
  .table-panel tr.is-deleted { background: rgba(255, 255, 255, 0.015); border-style: dashed; }
  .cell-text { min-width: 0; max-width: none; }
}

/* ── Feed rows (whole-row links) ── */
.feed-panel { padding: var(--s-2); }
.feed { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
.feed-row {
  position: relative;
  display: grid;
  grid-template-columns: 11.5rem 5.5rem minmax(0, 1fr) auto 5rem 16px;
  align-items: center;
  gap: var(--s-4);
  min-height: 52px;
  padding: var(--s-2) var(--s-4);
  border: 1px solid transparent;
  border-radius: 12px;
  color: var(--body);
  text-decoration: none;
  transition: transform 0.25s var(--ease), background 0.2s ease, border-color 0.2s ease;
}
.feed-row:hover {
  transform: translateX(3px);
  background: rgba(255, 255, 255, 0.025);
  border-color: rgba(255, 255, 255, 0.06);
}
.feed-row::before {
  content: "";
  position: absolute;
  left: 0;
  top: 14px;
  bottom: 14px;
  width: 2px;
  border-radius: 2px;
  background: var(--pulse);
  box-shadow: var(--glow-pulse);
  transform: scaleY(0);
  transition: transform 0.3s var(--ease);
}
.feed-row:hover::before { transform: scaleY(1); }
.feed-row.is-urgent::before { transform: scaleY(1); background: var(--danger); box-shadow: 0 0 10px rgba(248, 113, 113, 0.6); }
.feed-when { color: var(--bone-2); font: 500 12.5px/1.3 var(--font-mono); white-space: nowrap; }
.feed-from { color: var(--mist); font: 500 12.5px/1.3 var(--font-mono); }
.feed-what { color: var(--bone); font-size: 14px; }
.feed-tags { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 0; }
.feed-turns { color: var(--mist); font: 500 10px/1.3 var(--font-mono); letter-spacing: 0.12em; text-transform: uppercase; text-align: right; white-space: nowrap; }
.feed-turns b { color: var(--bone); font-size: 14px; letter-spacing: 0; margin-right: 2px; font-variant-numeric: tabular-nums; }
.chev { display: grid; place-items: center; color: var(--haze); transition: transform 0.25s var(--ease), color 0.2s ease; }
.feed-row:hover .chev { color: var(--pulse); transform: translateX(2px); }

/* ── Facts (definition lists) ── */
dl.facts {
  position: relative;
  display: grid;
  grid-template-columns: minmax(7.5rem, max-content) minmax(0, 1fr);
  column-gap: var(--s-4);
  margin: 0;
}
dl.facts dt {
  padding: var(--s-3) 0;
  color: var(--mist);
  font: 500 10px/1.5 var(--font-mono);
  letter-spacing: 0.15em;
  text-transform: uppercase;
}
/* A full-width hairline above each row, drawn from the term's static position. */
dl.facts dt::before {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  height: 1px;
  margin-top: calc(-1 * var(--s-3));
  background: var(--line-soft);
}
dl.facts dt:first-of-type::before { display: none; }
dl.facts dd { margin: 0; padding: 10px 0; color: var(--bone-2); font-size: 14px; }
dl.facts dd.mono { font-size: 13px; padding-top: 11px; }
dl.facts dd.when { padding-top: 11px; }
dl.facts dd.copy {
  justify-self: start;
  align-self: center;
  padding: 3px 8px;
  border: 1px solid var(--line-1);
  border-radius: var(--r-sm);
  background: var(--steel);
  color: var(--bone-2);
  font-size: 12px;
}
dl.facts dd .pill { margin-top: -2px; }

`;
