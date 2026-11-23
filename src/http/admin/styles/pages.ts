/** Page layer: the call page (facts, thread, timeline), the contact identity card, messages. */
export const PAGES_CSS = `
/* ── Call: numbers strip ── */
.metric-strip {
  list-style: none;
  display: flex;
  flex-wrap: wrap;
  gap: var(--s-2);
  margin: calc(-1 * var(--s-3)) 0 var(--s-6);
  padding: 0;
}
.metric-strip li {
  display: inline-flex;
  align-items: baseline;
  gap: var(--s-2);
  padding: 6px 14px;
  border: 1px solid var(--line-1);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.02);
}
.metric-strip b { color: var(--bone); font: 600 14px/1.2 var(--font-mono); font-variant-numeric: tabular-nums; }
.metric-strip span { color: var(--mist); font: 500 10px/1.2 var(--font-mono); letter-spacing: 0.14em; text-transform: uppercase; }

/* ── Call: thread beside its facts ── */
.call-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(280px, 340px);
  gap: var(--s-5);
  align-items: start;
}
.call-side {
  grid-column: 2;
  grid-row: 1;
  position: sticky;
  top: calc(var(--topbar-h) + var(--s-4));
  display: grid;
  gap: var(--s-4);
}
.call-thread { grid-column: 1; grid-row: 1; min-width: 0; }
.side-card { padding: var(--s-4) var(--s-5) var(--s-2); }
.side-card > .eyebrow { margin-bottom: var(--s-2); }
.side-card dl.facts { grid-template-columns: minmax(6.5rem, max-content) minmax(0, 1fr); }
.contact-card { border-color: rgba(255, 255, 255, 0.09); }

.thread-panel { padding: var(--s-5) var(--s-5) var(--s-6); }
.transcript { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--s-3); }
.turn {
  position: relative;
  max-width: min(82%, 40rem);
  padding: var(--s-3) var(--s-4) 14px;
  border-radius: 16px;
}
.turn p { color: var(--bone); font-size: 14.5px; line-height: 1.55; white-space: pre-wrap; }
.turn-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 10px;
  margin-bottom: 6px;
  color: var(--mist);
  font: 500 10px/1.5 var(--font-mono);
  letter-spacing: 0.12em;
  text-transform: uppercase;
}
.turn-head b { color: var(--bone-2); font-weight: 600; letter-spacing: 0.16em; }
.turn-head .pill { margin: 0; }
/* Metrics sit beneath the words as small key/value chips, same values as stored. */
.turn-metrics { list-style: none; display: flex; flex-wrap: wrap; gap: 4px; margin: var(--s-2) 0 0; padding: 0; }
.kv {
  padding: 0 7px;
  border: 1px solid var(--line-1);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.02);
  color: var(--mist);
  font: 500 10.5px/1.7 var(--font-mono);
  letter-spacing: 0.02em;
}
.turn-caller {
  align-self: flex-start;
  background: linear-gradient(170deg, rgba(255, 255, 255, 0.035), rgba(255, 255, 255, 0) 60%), var(--steel);
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-bottom-left-radius: 6px;
  box-shadow: var(--elev-1);
}
.turn-assistant {
  align-self: flex-end;
  background: var(--glass-mint);
  border: 1px solid rgba(228, 245, 122, 0.24);
  border-bottom-right-radius: 6px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 14px 36px -20px rgba(228, 245, 122, 0.35);
}
.turn-assistant .turn-head b { color: var(--pulse); }
.turn-assistant .turn-head b::before {
  content: "";
  display: inline-block;
  width: 5px;
  height: 5px;
  margin-right: 6px;
  border-radius: 50%;
  background: var(--pulse);
  box-shadow: var(--glow-pulse);
  vertical-align: 1px;
}
/* Non-speech rows and system events: a slim mono line across the thread. */
.turn.turn-line {
  align-self: stretch;
  max-width: none;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: center;
  gap: 2px var(--s-3);
  padding: 2px var(--s-2);
  background: none;
  border: 0;
  border-radius: 0;
  box-shadow: none;
  text-align: center;
}
.turn.turn-line::before, .turn.turn-line::after {
  content: "";
  flex: 1 1 24px;
  align-self: center;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.1));
}
.turn.turn-line::after { background: linear-gradient(90deg, rgba(255, 255, 255, 0.1), transparent); }
.turn.turn-line .turn-head { margin: 0; justify-content: center; }
.turn.turn-line .turn-head b { color: var(--mist); }
.turn.turn-line p { max-width: 52ch; color: var(--mist); font: 500 12px/1.5 var(--font-mono); }
.turn.turn-line .turn-metrics { margin: 0; justify-content: center; }

/* ── Audit timeline ── */
.timeline-panel { padding: var(--s-4) var(--s-5); }
.timeline { list-style: none; margin: 0; padding: 0; }
.tl-item {
  position: relative;
  display: grid;
  grid-template-columns: 11.5rem minmax(0, 1fr);
  gap: var(--s-1) var(--s-4);
  padding: var(--s-2) 0 var(--s-3) 26px;
}
.tl-item::before {
  content: "";
  position: absolute;
  left: 0;
  top: 13px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--obsidian);
  border: 1.5px solid var(--mist);
}
.tl-item::after {
  content: "";
  position: absolute;
  left: 4px;
  top: 26px;
  bottom: -9px;
  width: 1px;
  background: linear-gradient(180deg, var(--line-2), rgba(255, 255, 255, 0.03));
}
.tl-item:last-child::after { display: none; }
.tl-receptionist::before, .tl-system::before { border-color: var(--pulse); box-shadow: 0 0 10px rgba(228, 245, 122, 0.55); }
.tl-item time { color: var(--bone-2); font: 500 12px/1.9 var(--font-mono); white-space: nowrap; }
.tl-body { display: grid; gap: 4px; min-width: 0; }
.tl-action { color: var(--bone); font: 500 14px/1.6 var(--font-mono); letter-spacing: 0.01em; }
.tl-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px var(--s-2); color: var(--mist); font-size: 12px; }
.tl-meta .pill { margin: 0; }

/* ── Contact identity card ── */
.identity {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: var(--s-5);
  padding: var(--s-6);
}
.avatar {
  display: grid;
  place-items: center;
  width: 72px;
  height: 72px;
  border-radius: 20px;
  color: var(--bone);
  font: 700 24px/1 var(--font-sans);
  letter-spacing: -0.02em;
  background: linear-gradient(160deg, rgba(228, 245, 122, 0.14), rgba(228, 245, 122, 0.015) 70%), var(--steel);
  box-shadow: inset 0 0 0 1px rgba(228, 245, 122, 0.22), 0 0 40px -10px rgba(228, 245, 122, 0.35);
}
.identity.is-deleted .avatar {
  color: var(--mist);
  background: var(--steel);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1);
}
.identity-main { display: grid; gap: var(--s-3); min-width: 0; }
.identity-verified { display: flex; flex-wrap: wrap; gap: 0; }

/* ── Message pages (not found, bad request, error) ── */
.message {
  max-width: 600px;
  margin: 6vh auto 0;
  padding: var(--s-8) var(--s-7) var(--s-7);
  display: grid;
  justify-items: center;
  gap: var(--s-3);
  text-align: center;
  box-shadow: var(--shadow-float);
}
.message-mark {
  display: grid;
  place-items: center;
  width: 76px;
  height: 76px;
  margin-bottom: var(--s-3);
  border-radius: 50%;
  border: 1px solid rgba(228, 245, 122, 0.3);
  color: var(--pulse);
  background: radial-gradient(circle at 50% 40%, rgba(228, 245, 122, 0.14), transparent 70%);
  box-shadow: 0 0 0 10px rgba(228, 245, 122, 0.025), 0 0 0 11px rgba(228, 245, 122, 0.07), 0 0 0 26px rgba(228, 245, 122, 0.015), 0 0 0 27px rgba(255, 255, 255, 0.035);
}
.message h1 { font-size: clamp(30px, 3vw + 12px, 42px); }
.message .lede { max-width: 44ch; }
.message-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--s-3); margin-top: var(--s-4); }

/* ── Responsive ── */
@media (max-width: 1080px) {
  .stats-hero { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .call-grid { grid-template-columns: minmax(0, 1fr); }
  .call-side { grid-column: 1; grid-row: auto; position: static; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); align-items: start; }
  .call-thread { grid-row: auto; }
  .feed-row { grid-template-columns: 10.5rem 5rem minmax(0, 1fr) auto 16px; }
  .feed-turns { display: none; }
}
@media (max-width: 760px) {
  .feed-row {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas: "when from" "what what" "tags tags";
    gap: 4px var(--s-3);
    padding: var(--s-3) var(--s-3) var(--s-3) var(--s-4);
  }
  .feed-when { grid-area: when; }
  .feed-from { grid-area: from; text-align: right; }
  .feed-what { grid-area: what; }
  .feed-tags { grid-area: tags; justify-content: flex-start; }
  .feed-tags:empty { display: none; }
  .chev { display: none; }
  .turn { max-width: 92%; }
  .thread-panel { padding: var(--s-4) var(--s-3); }
  .tl-item { grid-template-columns: minmax(0, 1fr); }
  .identity { grid-template-columns: minmax(0, 1fr); padding: var(--s-5); }
  .avatar { width: 56px; height: 56px; border-radius: 16px; font-size: 19px; }
  .scroll { max-height: none; }
  .message { padding: var(--s-7) var(--s-5) var(--s-6); }
}
@media (max-width: 480px) {
  .stats-hero { gap: var(--s-2); }
  .stats-hero .stat { padding: var(--s-4) var(--s-3) var(--s-4) var(--s-4); }
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--s-2); }
  dl.facts { grid-template-columns: minmax(0, 1fr); }
  dl.facts dt { padding-bottom: 0; }
  dl.facts dd { padding-top: 2px; }
  dl.facts dd.copy { margin: 4px 0 var(--s-3); }
  .side-card { padding: var(--s-4); }
}
.heat { display: grid; gap: 6px; }
.heat-row { display: grid; grid-template-columns: 2.5rem repeat(6, 1fr); gap: 6px; align-items: center; }
.heat-day { color: var(--mist); font-size: 12px; }
.heat-cell { display: block; height: 22px; border-radius: 6px; background: var(--steel); }
.heat-1 { background: var(--violet); opacity: 0.45; }
.heat-2 { background: var(--violet); opacity: 0.75; }
.heat-3 { background: var(--violet-deep); }
.heat-scale { display: flex; gap: 6px; align-items: center; color: var(--mist); font-size: 12px; }
.heat-scale .heat-cell { width: 18px; height: 12px; }
.desk-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--s-3); }
.desk-card { background: var(--ink); border: 1px solid var(--line-1); border-radius: 18px; padding: var(--s-4); }
.desk-actions { display: flex; gap: var(--s-2); margin-top: var(--s-3); }
.desk-actions button, .desk-actions a { border-radius: 999px; }
`;
