/** Data layer: tables (cards on a phone), call rows, definition-list facts, plain lists. */
export const DATA_CSS = `
.table-panel { overflow: hidden; }
time { white-space: nowrap; }
.scroll { overflow-x: auto; }
.scroll:focus-visible { outline-offset: -2px; border-radius: var(--radius-container); }
table { width: 100%; min-width: 34rem; border-collapse: collapse; }
caption {
  caption-side: top;
  padding: var(--spacing-3) var(--spacing-5);
  color: var(--color-text-primary);
  font-weight: var(--font-weight-semibold);
  text-align: left;
}
caption .count { margin-left: var(--spacing-2); color: var(--color-text-secondary); font-weight: var(--font-weight-normal); }
.block > .block-head + .table-panel:not(:has(~ .panel)) caption {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.block > .block-head + .table-panel:not(:has(~ .panel)) thead th { border-top: 0; }
.th-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
thead th {
  padding: var(--spacing-2) var(--spacing-3);
  border-top: var(--border-width) solid var(--color-border);
  border-bottom: var(--border-width) solid var(--color-border);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
  text-align: left;
  vertical-align: bottom;
  white-space: nowrap;
}
tbody td { padding: var(--spacing-3); border-bottom: var(--border-width) solid var(--color-border); vertical-align: top; }
td { overflow-wrap: break-word; unicode-bidi: isolate; }
th .th-sub { display: block; }
th .th-dot { display: none; }
th:first-child, td:first-child { padding-left: var(--spacing-5); }
th:last-child, td:last-child { padding-right: var(--spacing-5); }
tbody tr:last-child td { border-bottom: 0; }
tbody tr { transition: background-color var(--duration-fast) var(--ease-standard); }
tbody tr:hover { background: var(--color-overlay-hover); }
tbody tr.is-deleted td { color: var(--color-text-secondary); }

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
.cell-main { display: block; }
.cell-sub { display: block; margin-top: 0.125rem; color: var(--color-text-secondary); font-size: var(--font-size-sm); }
td.status .pill, td.flags .pill { display: flex; width: max-content; margin: 0 0 var(--spacing-1); }
td.status .pill:last-child, td.flags .pill:last-child { margin-bottom: 0; }
td.strong, td.strong .cell-main, td.strong a { font-weight: var(--font-weight-medium); }
td.when, th.when, dd.when, td.num { font-variant-numeric: tabular-nums; }
td.num, th.num { text-align: right; }
td.copy { color: var(--color-text-secondary); font-size: var(--font-size-sm); }
.chip { color: var(--color-text-secondary); white-space: nowrap; }

@media (width < 768px) {
  .table-panel { overflow: visible; background: none; border: 0; border-radius: 0; }
  .table-panel .scroll { overflow: visible; }
  .table-panel table { display: block; min-width: 0; }
  .table-panel caption { display: block; padding: 0 0 var(--spacing-2); }
  .table-panel thead {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .table-panel tbody { display: grid; gap: var(--spacing-3); }
  .table-panel tr {
    position: relative;
    display: grid;
    grid-template-columns: minmax(min(10.5rem, 62%), 1fr) auto;
    gap: var(--spacing-3);
    padding: var(--spacing-4);
    background: var(--color-background-surface);
    border: var(--border-width) solid var(--color-border-emphasized);
    border-radius: var(--radius-container);
  }
  .table-panel td { display: block; grid-column: 1 / -1; min-width: 0; padding: 0; border: 0; text-align: left; }
  .table-panel td:first-child { grid-column: 1; grid-row: 1; }
  .table-panel td.status { grid-column: 2; grid-row: 1; justify-self: end; }
  .table-panel td.status ~ td.status, .table-panel td.status:first-child { grid-column: 1 / -1; grid-row: auto; justify-self: stretch; }
  .table-panel td.status, .table-panel td.status .pill, .table-panel td.when { white-space: normal; }
  .table-panel td.num, .table-panel td.mono, .table-panel td.copy { white-space: normal; }
  .table-panel td.mono, .table-panel td.copy { word-break: break-all; }
  .table-panel td[data-label]::before {
    content: attr(data-label);
    display: block;
    color: var(--color-text-secondary);
    font-family: var(--font-family-body);
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-normal);
  }
  .table-panel td[data-label=""]::before, .table-panel td:empty { display: none; }
  .table-panel tbody tr:hover { background: var(--color-background-surface); }
  .table-panel tr.is-deleted { border-style: dashed; }
  .cell-text { min-width: 0; max-width: none; }
}

.feed { list-style: none; margin: 0; padding: 0; }
.feed li + li { border-top: var(--border-width) solid var(--color-border); }
.feed-row {
  display: grid;
  grid-template-columns: 12rem 6rem minmax(0, 1fr) auto 1rem;
  align-items: center;
  gap: var(--spacing-4);
  min-height: var(--spacing-12);
  padding: var(--spacing-2) var(--spacing-5);
  border-radius: var(--radius-container);
  text-decoration: none;
  transition: background-color var(--duration-fast) var(--ease-standard);
}
.feed-row:hover { background: var(--color-overlay-hover); }
.feed-row:focus-visible { outline-offset: -2px; border-radius: var(--radius-container); }
.feed-when { font-variant-numeric: tabular-nums; }
.feed-from { color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.feed-tags { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--spacing-1); }
@media (width < 768px) {
  .feed-row {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: "what what" "when from" "tags tags";
    gap: var(--spacing-1) var(--spacing-3);
    padding: var(--spacing-3) var(--spacing-4);
  }
  .feed-when { grid-area: when; color: var(--color-text-secondary); font-size: var(--font-size-sm); }
  .feed-from { grid-area: from; font-size: var(--font-size-sm); }
  .feed-what { grid-area: what; font-weight: var(--font-weight-medium); }
  .feed-tags { grid-area: tags; justify-content: flex-start; }
  .feed-tags:empty, .feed-row .chev { display: none; }
}

.work { list-style: none; margin: 0; padding: 0; }
.work li { display: flex; align-items: baseline; justify-content: space-between; gap: var(--spacing-4); padding: var(--spacing-3) var(--spacing-5); }
.work li + li { border-top: var(--border-width) solid var(--color-border); }
.work b { font-size: var(--font-size-lg); font-variant-numeric: tabular-nums; }

dl.facts {
  display: grid;
  grid-template-columns: minmax(0, 10rem) minmax(0, 1fr);
  margin: 0;
}
dl.facts > div { display: contents; }
dl.facts dt, dl.facts dd { padding: var(--spacing-2) 0; border-top: var(--border-width) solid var(--color-border); }
dl.facts > dt:first-of-type, dl.facts > dt:first-of-type + dd, dl.facts > div:first-child > * { border-top: 0; }
dl.facts dt { padding-right: var(--spacing-4); color: var(--color-text-secondary); overflow-wrap: anywhere; }
dl.facts dd { min-width: 0; margin: 0; }
dl.facts dd .pill { white-space: normal; }
dl.facts dd.copy { font-size: var(--font-size-sm); }
.facts-panel { padding: var(--spacing-2) var(--spacing-5); }
.block > dl.facts, .stage > dl.facts {
  margin: var(--spacing-4) 0;
  padding: var(--spacing-2) var(--spacing-5);
  background: var(--color-background-surface);
  border: var(--border-width) solid var(--color-border-emphasized);
  border-radius: var(--radius-container);
}
.block > .block-head + dl.facts { margin-top: 0; }
@media (width < 768px) {
  dl.facts { grid-template-columns: minmax(0, 6.5rem) minmax(0, 1fr); }
  dl.facts dt { padding-right: var(--spacing-3); }
  dl.facts dd time { white-space: normal; }
  dl.facts dd.when { font-size: var(--font-size-sm); line-height: 1.6; }
  .facts-panel, .block > dl.facts, .stage > dl.facts, .work li { padding-left: var(--spacing-4); padding-right: var(--spacing-4); }
}
`;
