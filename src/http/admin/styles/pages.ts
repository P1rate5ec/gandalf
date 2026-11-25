/** Page layer: the call page (note, who, words), the contact card, More and Settings, messages. */
export const PAGES_CSS = `
.call-top { display: grid; gap: var(--spacing-4); margin-bottom: var(--spacing-8); }
.call-note { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--spacing-2); padding: var(--spacing-4) var(--spacing-5); }
.call-note p { color: var(--color-text-secondary); }
.call-note p, .call-note .pill { overflow-wrap: anywhere; white-space: normal; }
.call-thread { min-width: 0; }
.side-card { padding: var(--spacing-3) var(--spacing-5); }
.side-card h2 { padding: var(--spacing-1) 0 var(--spacing-2); }

.thread-panel { padding: var(--spacing-5); }
.transcript { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--spacing-3); }
.turn { max-width: min(80%, 40rem); padding: var(--spacing-2) var(--spacing-4) var(--spacing-3); border-radius: var(--radius-container); }
.turn p { white-space: pre-wrap; }
.turn-head { display: flex; flex-wrap: wrap; align-items: center; gap: 0 var(--spacing-2); color: var(--color-text-secondary); font-size: var(--font-size-sm); }
.turn-head .pill { margin: 0; }
.turn-caller { align-self: flex-start; background: var(--color-background-gray); }
.turn-caller .turn-head { color: var(--color-text-gray); }
.turn-assistant { align-self: flex-end; border: var(--border-width) solid var(--color-border-emphasized); }
.turn.turn-line { align-self: stretch; max-width: none; padding: 0; border: 0; border-radius: 0; background: none; color: var(--color-text-secondary); }
.turn.turn-line .turn-head { color: var(--color-text-secondary); }
.turn-metrics { list-style: none; display: flex; flex-wrap: wrap; gap: var(--spacing-1) var(--spacing-3); margin: var(--spacing-1) 0 0; padding: 0; font-family: var(--font-family-code); font-size: var(--font-size-sm); }

.timeline-panel { padding: var(--spacing-2) var(--spacing-5); }
.timeline { list-style: none; margin: 0; padding: 0; }
.tl-item { display: grid; grid-template-columns: 12rem minmax(0, 1fr); gap: 0 var(--spacing-4); padding: var(--spacing-2) 0; }
.tl-item + .tl-item { border-top: var(--border-width) solid var(--color-border); }
.tl-when { color: var(--color-text-secondary); font-variant-numeric: tabular-nums; }
.tl-body { min-width: 0; }
.tl-meta { display: flex; flex-wrap: wrap; align-items: center; gap: var(--spacing-1) var(--spacing-2); color: var(--color-text-secondary); font-size: var(--font-size-sm); }
.tl-meta .pill { margin: 0; }

.identity { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--spacing-5); padding: var(--spacing-5); }
.avatar {
  display: grid;
  place-items: center;
  width: 3.5rem;
  height: 3.5rem;
  border-radius: var(--radius-full);
  background: var(--color-background-gray);
  color: var(--color-text-gray);
  font-size: var(--font-size-lg);
  font-weight: var(--font-weight-semibold);
}
.identity-main { display: grid; gap: var(--spacing-2); min-width: 0; }
.identity-verified { display: flex; flex-wrap: wrap; gap: var(--spacing-1); }

.place-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(20rem, 100%), 1fr)); gap: var(--spacing-4); }
.place-list ul { list-style: none; margin: 0; padding: 0; }
.place-list h2 { padding: var(--spacing-4) var(--spacing-5) var(--spacing-2); }
.place-list li { border-top: var(--border-width) solid var(--color-border); }
.place-list ul:first-child li:first-child { border-top: 0; }
.place-list a { display: block; padding: var(--spacing-3) var(--spacing-5); text-decoration: none; transition: background-color var(--duration-fast) var(--ease-standard); }
.place-list a:hover { background: var(--color-overlay-hover); }
.place-list a:focus-visible { outline-offset: -2px; border-radius: var(--radius-container); }
.place-list a b { display: block; font-weight: var(--font-weight-medium); }
.place-list a span { display: block; color: var(--color-text-secondary); }

.message { max-width: 36rem; margin: var(--spacing-10) auto 0; padding: var(--spacing-10) var(--spacing-6); display: grid; justify-items: center; gap: var(--spacing-3); text-align: center; }
.message-mark { color: var(--color-icon-secondary); }
.message-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--spacing-2); margin-top: var(--spacing-3); }

@media (width < 768px) {
  .turn { max-width: 94%; padding: var(--spacing-2) var(--spacing-3); }
  .thread-panel { padding: var(--spacing-3); }
  .tl-item { grid-template-columns: minmax(0, 1fr); }
  .identity { grid-template-columns: minmax(0, 1fr); padding: var(--spacing-4); }
  .side-card, .call-note, .timeline-panel { padding-left: var(--spacing-4); padding-right: var(--spacing-4); }
  .message { margin-top: var(--spacing-5); }
}
`;
