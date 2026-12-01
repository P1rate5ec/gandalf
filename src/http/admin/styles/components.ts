/** Component layer: page head, sections, empty states, notes, details, forms, pager. */
export const COMPONENTS_CSS = `
.pagehead { display: grid; gap: var(--spacing-2); margin-bottom: var(--spacing-6); }
.pagehead-tags { display: flex; flex-wrap: wrap; gap: var(--spacing-1); }
.h1-meta { color: var(--color-text-secondary); font-size: var(--font-size-lg); font-weight: var(--font-weight-normal); letter-spacing: 0; }
.lede { max-width: 66ch; color: var(--color-text-secondary); }

.block { margin-top: var(--spacing-8); }
.pagehead + .block { margin-top: 0; }
.stage > .block + .panel { margin-top: var(--spacing-8); }
form + .hint { margin-top: var(--spacing-2); }
.block-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--spacing-1) var(--spacing-4);
  margin-bottom: var(--spacing-3);
}
.hint { color: var(--color-text-secondary); font-size: var(--font-size-sm); }
.hint a { color: var(--color-text-secondary); }
.hint a:hover { color: var(--color-text-primary); }
.stage > .panel + .panel, .stage > .panel + .note, .stage > .note + .panel, .block > * + .panel, .block > * + form, .block > .panel + .desk-actions, .stage > .panel + form, .more-body .panel + .panel { margin-top: var(--spacing-4); }
.block > .block-head + * { margin-top: 0; }

.pill-tomb { text-decoration: line-through; }

.empty { display: grid; justify-items: start; gap: var(--spacing-1); padding: var(--spacing-4) var(--spacing-5); text-align: left; }
.empty-title { font-weight: var(--font-weight-semibold); }
.block > .block-head + .empty:not(:has(~ .panel)) .empty-title, .pagehead + .empty .empty-title, .pagehead + .page-links + .empty .empty-title, .call-thread > .block-head + .empty .empty-title { display: none; }
.empty-text { color: var(--color-text-secondary); }

.note {
  display: flex;
  align-items: flex-start;
  gap: var(--spacing-3);
  max-width: 72ch;
  margin: var(--spacing-4) 0;
  color: var(--color-text-primary);
}
.note .ico { margin-top: 0.15rem; color: var(--color-text-secondary); }
.note-copper, .note-neutral, .note-danger {
  padding: var(--spacing-3) var(--spacing-4);
  border-radius: var(--radius-element);
  background: var(--color-background-gray);
}
.note-neutral { color: var(--color-text-gray); }
.note-neutral .ico { color: var(--color-text-gray); }
.note-copper { background: var(--color-warning-muted); color: var(--color-on-warning-muted); }
.note-copper .ico, .note-copper a { color: var(--color-on-warning-muted); }
.note-danger { background: var(--color-error-muted); color: var(--color-on-error-muted); }

.page-links { display: flex; flex-wrap: wrap; gap: var(--spacing-2); margin: var(--spacing-4) 0; }
.block .page-links { margin-bottom: 0; }
.desk-stop { margin-top: var(--spacing-8); }

.pager { display: flex; justify-content: flex-end; margin-top: var(--spacing-4); }
.chev { display: grid; place-items: center; color: var(--color-icon-secondary); }
.btn .chev { color: inherit; }

details.more { margin-top: var(--spacing-8); }
details.more > summary {
  display: flex;
  width: 100%;
  justify-content: flex-start;
  padding: var(--spacing-2) var(--spacing-4);
  border-color: var(--color-border-emphasized);
  border-radius: var(--radius-container);
  list-style: none;
}
details.more > summary::-webkit-details-marker { display: none; }
details.more > summary::before {
  content: "";
  flex: none;
  width: 0.4375rem;
  height: 0.4375rem;
  margin: 0 0.25rem 0 0.125rem;
  border-right: 0.125rem solid var(--color-icon-secondary);
  border-bottom: 0.125rem solid var(--color-icon-secondary);
  transform: rotate(-45deg);
}
details.more[open] > summary::before { transform: rotate(45deg); }
details.more > summary:hover { border-color: var(--color-accent); }
details.more > summary:focus-visible { border-radius: var(--radius-container); }
.more-body { padding-top: var(--spacing-4); }
.more-body > .block:first-child { margin-top: 0; }

.desk-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--spacing-3); }
.desk-card {
  padding: var(--spacing-4);
  background: var(--color-background-surface);
  border: var(--border-width) solid var(--color-border-emphasized);
  border-radius: var(--radius-container);
}
.desk-card > p + p { margin-top: var(--spacing-2); }
.desk-card > p + button { margin-top: var(--spacing-3); }
.desk-actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--spacing-2); }
.desk-card .desk-actions { margin-top: var(--spacing-3); }
.desk-card .desk-actions > form { margin-top: 0; }
.desk-card > .hint { margin-top: var(--spacing-2); }
.field { display: grid; align-content: end; gap: var(--spacing-1); min-width: 0; }
.field > span { color: var(--color-text-secondary); font-size: var(--font-size-sm); }
.desk-form { display: grid; gap: var(--spacing-3); justify-items: start; }
.desk-form > .field { width: 100%; }
.desk-actions:has(> .field) { align-items: end; }
.desk-actions > .field { flex: 1 1 13rem; max-width: 100%; }
.desk-actions > input:not([type="hidden"]), .desk-actions > select { flex: 1 1 13rem; width: auto; max-width: 100%; }
.desk-actions > button { flex: none; max-width: 100%; }
form + form { margin-top: var(--spacing-3); }
td form + form, td .desk-actions + .desk-actions { margin-top: var(--spacing-2); }
.desk-actions > form { margin: 0; }
.photo-list { list-style: none; margin: 0; padding: var(--spacing-2) var(--spacing-5); }
.photo-list li { padding: var(--spacing-2) 0; }
`;
