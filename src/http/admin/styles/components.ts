/** Component layer: page head, sections, panels, pills, stat tiles, empty states, notes, buttons. */
export const COMPONENTS_CSS = `
/* ── Page head ── */
.pagehead {
  position: relative;
  display: grid;
  gap: var(--s-3);
  padding-bottom: var(--s-5);
  margin-bottom: var(--s-6);
}
.pagehead::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 1px;
  /* Two layers: a short bright band that rests past the right end (the entry sweep
     moves it across once, motion.ts), over the rule itself. */
  background:
    linear-gradient(90deg, transparent, rgba(241, 236, 226, 0.85), transparent) 260% 0 / 28% 100% no-repeat,
    linear-gradient(90deg, rgba(110, 231, 183, 0.42), rgba(255, 255, 255, 0.09) 32%, rgba(255, 255, 255, 0.03) 70%, transparent);
}
.pagehead-top { display: flex; flex-wrap: wrap; align-items: center; gap: var(--s-2) var(--s-4); }
.pagehead-tags { display: flex; flex-wrap: wrap; gap: 6px; }
.h1-meta {
  display: inline-block;
  margin-left: var(--s-2);
  color: var(--mist);
  font: 500 0.42em/1 var(--font-mono);
  letter-spacing: 0.04em;
  vertical-align: 0.42em;
  white-space: nowrap;
}
.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  color: var(--mist);
  font: 500 11px/1.3 var(--font-mono);
  letter-spacing: 0.18em;
  text-transform: uppercase;
}
.eyebrow::before {
  content: "";
  flex: none;
  width: 5px;
  height: 5px;
  background: var(--pulse);
  box-shadow: var(--glow-pulse);
}
.lede { max-width: 66ch; color: var(--mist); font-size: 15px; line-height: 1.6; }
.kbd {
  padding: 1px 7px;
  border: 1px solid var(--line-1);
  border-radius: 5px;
  background: var(--steel);
  color: var(--bone-2);
  white-space: nowrap;
}

/* ── Sections ── */
.block { margin-top: var(--s-7); }
.block-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--s-1) var(--s-4);
  margin-bottom: var(--s-3);
}
.block-head h2 a { color: var(--bone); text-decoration-color: rgba(255, 255, 255, 0.18); }
.block-head h2 a:hover { text-decoration-color: var(--pulse); }
.hint {
  color: var(--mist);
  font: 500 10px/1.4 var(--font-mono);
  letter-spacing: 0.16em;
  text-transform: uppercase;
}
.hint a { color: var(--mist); }
.hint a:hover { color: var(--bone); }

/* ── Panels: layered glass, inner top highlight, deep shadow ── */
.panel {
  position: relative;
  background: var(--glass);
  border: 1px solid var(--line-1);
  border-radius: var(--r-lg);
  box-shadow: var(--shadow-card);
}

/* ── Pills: tracked mono, a small dot, text always present ── */
.pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 2px 6px 2px 0;
  padding: 3px 9px 3px 8px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 999px;
  background: var(--steel);
  color: var(--mist);
  font: 500 10px/1.35 var(--font-mono);
  letter-spacing: 0.13em;
  text-transform: uppercase;
  white-space: nowrap;
  vertical-align: middle;
}
.pill:last-child { margin-right: 0; }
.pill::before {
  content: "";
  flex: none;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.85;
}
.pill-mint { color: var(--pulse); background: var(--pulse-tint); border-color: rgba(110, 231, 183, 0.2); }
.pill-mint::before { opacity: 1; box-shadow: 0 0 8px rgba(110, 231, 183, 0.8); }
.pill-copper { color: var(--ember); background: var(--ember-tint); border-color: rgba(251, 146, 60, 0.24); }
.pill-copper::before { opacity: 1; box-shadow: 0 0 8px rgba(251, 146, 60, 0.6); }
.pill-danger { color: var(--danger); background: var(--danger-tint); border-color: var(--line-danger); }
.pill-danger::before { opacity: 1; box-shadow: 0 0 8px rgba(248, 113, 113, 0.7); }
.pill-flag { background: transparent; border-style: dashed; border-color: rgba(255, 255, 255, 0.18); }
.pill-flag::before { width: 4px; height: 4px; border-radius: 1px; opacity: 0.6; }
.pill-check::before {
  width: 7px;
  height: 4px;
  margin: -2px 1px 0 0;
  border-radius: 0;
  background: none;
  border-left: 1.5px solid currentColor;
  border-bottom: 1.5px solid currentColor;
  transform: rotate(-45deg);
  box-shadow: none;
}
.pill-tomb { text-decoration: line-through; text-decoration-color: rgba(148, 163, 184, 0.5); }

/* ── Stat tiles ── */
.stats {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
  gap: var(--s-3);
}
.stat {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--s-2);
  padding: var(--s-4) var(--s-4) var(--s-4) var(--s-5);
  overflow: hidden;
  background: var(--glass);
  border: 1px solid var(--line-1);
  border-radius: var(--r-md);
  box-shadow: var(--shadow-card);
  transition: transform 0.35s var(--ease), border-color 0.35s ease;
}
.stat::before {
  content: "";
  position: absolute;
  left: 0;
  top: var(--s-4);
  bottom: var(--s-4);
  width: 2px;
  border-radius: 0 2px 2px 0;
  background: rgba(255, 255, 255, 0.12);
}
.stat::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.14), transparent);
}
.stat:hover { transform: translateY(-3px); border-color: rgba(255, 255, 255, 0.14); }
.stat b {
  order: 1;
  color: var(--bone);
  font: 600 30px/1 var(--font-mono);
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
}
.stat span {
  order: 0;
  color: var(--mist);
  font: 500 10px/1.3 var(--font-mono);
  letter-spacing: 0.16em;
  text-transform: uppercase;
}
.stat small { order: 2; color: var(--mist); font-size: 12px; line-height: 1.4; }
.stat-mint { border-color: rgba(110, 231, 183, 0.2); }
.stat-mint::before { background: var(--pulse); box-shadow: var(--glow-pulse); }
.stat-mint::after { background: linear-gradient(90deg, transparent, rgba(110, 231, 183, 0.55), transparent); }
.stat-copper { border-color: rgba(251, 146, 60, 0.22); }
.stat-copper::before { background: var(--ember); box-shadow: 0 0 12px rgba(251, 146, 60, 0.6); }
.stat-copper::after { background: linear-gradient(90deg, transparent, rgba(251, 146, 60, 0.5), transparent); }
.stat-danger { border-color: var(--line-danger); }
.stat-danger::before { background: var(--danger); box-shadow: 0 0 12px rgba(248, 113, 113, 0.7); }
.stat-danger::after { background: linear-gradient(90deg, transparent, rgba(248, 113, 113, 0.55), transparent); }
.stats-hero { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--s-4); }

/* ── HUD corner ticks: two hairline brackets on the tiles and the record cards ── */
.stat, .hud {
  --tick: rgba(110, 231, 183, 0.5);
  background:
    linear-gradient(var(--tick), var(--tick)) left 10px top 10px / 9px 1px no-repeat,
    linear-gradient(var(--tick), var(--tick)) left 10px top 10px / 1px 9px no-repeat,
    linear-gradient(var(--tick), var(--tick)) right 10px bottom 10px / 9px 1px no-repeat,
    linear-gradient(var(--tick), var(--tick)) right 10px bottom 10px / 1px 9px no-repeat,
    var(--glass);
}
.stat-neutral { --tick: rgba(110, 231, 183, 0.32); }
.stat-copper { --tick: rgba(251, 146, 60, 0.5); }
.stat-danger { --tick: rgba(248, 113, 113, 0.55); }
.stats-hero .stat { padding: var(--s-5) var(--s-5) var(--s-5) var(--s-6); border-radius: var(--r-lg); }
.stats-hero .stat b { font-size: clamp(34px, 3vw + 12px, 46px); }
.stats-hero .stat::before { top: var(--s-5); bottom: var(--s-5); }

/* ── Empty states and notes ── */
.empty {
  display: grid;
  justify-items: center;
  gap: var(--s-2);
  padding: var(--s-7) var(--s-5);
  text-align: center;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.02), rgba(255, 255, 255, 0)), rgba(16, 16, 25, 0.55);
  border-style: dashed;
  border-color: rgba(255, 255, 255, 0.1);
  box-shadow: var(--elev-1);
}
.empty-mark {
  display: grid;
  place-items: center;
  width: 52px;
  height: 52px;
  margin-bottom: var(--s-2);
  border-radius: 50%;
  border: 1px solid var(--line-2);
  background: radial-gradient(circle at 50% 35%, rgba(110, 231, 183, 0.1), transparent 70%);
  box-shadow: 0 0 0 6px rgba(255, 255, 255, 0.015), 0 0 0 7px rgba(255, 255, 255, 0.04);
  color: var(--mist);
}
.empty .eyebrow::before { display: none; }
.empty-text { color: var(--body); font-size: 14px; }
.note {
  display: flex;
  align-items: flex-start;
  gap: var(--s-3);
  max-width: 72ch;
  padding: var(--s-3) var(--s-4);
  border: 1px solid var(--line-ember);
  border-radius: var(--r-md);
  background: var(--ember-tint);
  color: var(--bone-2);
  font-size: 14px;
}
.note .ico { flex: none; margin-top: 3px; color: var(--ember); }
.note-neutral { border-color: var(--line-2); background: rgba(255, 255, 255, 0.03); margin-bottom: var(--s-5); }
.note-neutral .ico { color: var(--mist); }

/* ── Buttons (links styled as buttons) ── */
.btn {
  display: inline-flex;
  align-items: center;
  gap: var(--s-2);
  height: 40px;
  padding: 0 18px;
  border-radius: var(--r-btn);
  background: var(--bone);
  color: var(--obsidian);
  font: 600 14px/1 var(--font-sans);
  letter-spacing: -0.005em;
  text-decoration: none;
  transition: transform 0.2s var(--ease), box-shadow 0.25s ease, background 0.25s ease;
}
.btn:hover { transform: translateY(-1px); box-shadow: 0 8px 24px -10px rgba(241, 236, 226, 0.45); }
.btn-ghost { background: transparent; color: var(--bone); border: 1px solid var(--line-2); }
.btn-ghost:hover { border-color: rgba(110, 231, 183, 0.4); box-shadow: 0 0 0 4px rgba(110, 231, 183, 0.08); }
.btn .chev { color: inherit; }
.pager { display: flex; justify-content: flex-end; margin-top: var(--s-4); }
`;
