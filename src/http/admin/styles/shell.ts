/** Shell layer: the sticky sidebar rail, its nav, the glass topbar, the stage and the footer. */
export const SHELL_CSS = `
.shell {
  position: relative;
  z-index: 1;
  display: grid;
  grid-template-columns: var(--rail-w) minmax(0, 1fr);
  min-height: 100vh;
}

/* ── Rail ── */
.rail {
  position: sticky;
  top: 0;
  z-index: 5;
  height: 100vh;
  display: flex;
  flex-direction: column;
  gap: var(--s-6);
  padding: var(--s-5) var(--s-3) var(--s-4);
  border-right: 1px solid rgba(255, 255, 255, 0.05);
  background: linear-gradient(180deg, rgba(11, 11, 17, 0.86), rgba(10, 10, 15, 0.72));
  -webkit-backdrop-filter: blur(22px) saturate(150%);
  backdrop-filter: blur(22px) saturate(150%);
  overflow-y: auto;
}
.brand {
  display: flex;
  align-items: center;
  gap: var(--s-3);
  padding: var(--s-1) var(--s-3);
}
.brand-mark {
  position: relative;
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--pulse);
  box-shadow: 0 0 0 3px rgba(110, 231, 183, 0.12), var(--glow-pulse);
}
.brand-text { display: grid; gap: 3px; min-width: 0; }
.brand-word {
  color: var(--bone);
  font: 800 14px/1.1 var(--font-sans);
  letter-spacing: 0.1em;
  text-transform: uppercase;
}
.brand-sub {
  color: var(--mist);
  font: 500 9.5px/1.2 var(--font-mono);
  letter-spacing: 0.18em;
  text-transform: uppercase;
  white-space: nowrap;
}

.nav { display: grid; gap: var(--s-5); }
.nav-label {
  margin: 0 0 var(--s-2);
  padding: 0 var(--s-3);
  color: var(--mist);
  font: 500 9.5px/1.2 var(--font-mono);
  letter-spacing: 0.22em;
  text-transform: uppercase;
}
.nav ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
.nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
  padding: 0 var(--s-3);
  border-radius: var(--r-btn);
  color: var(--mist);
  font: 500 11px/1 var(--font-mono);
  letter-spacing: 0.14em;
  text-transform: uppercase;
  text-decoration: none;
  transition: background 0.2s ease, color 0.2s ease, box-shadow 0.2s ease;
}
.nav-item .ico { color: var(--haze); transition: transform 0.25s var(--ease), color 0.2s ease; }
.nav-item::before {
  content: "";
  position: absolute;
  left: -1px;
  top: 50%;
  width: 2px;
  height: 0;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.2);
  transform: translateY(-50%);
  transition: height 0.3s var(--ease), background 0.2s ease;
}
.nav-item:hover {
  color: var(--bone);
  background: rgba(255, 255, 255, 0.03);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
}
.nav-item:hover .ico { color: var(--mist); transform: translateX(2px); }
.nav-item:hover::before { height: 12px; }
.nav-item[aria-current] {
  color: var(--bone);
  background: rgba(110, 231, 183, 0.06);
  box-shadow: inset 0 0 0 1px rgba(110, 231, 183, 0.18);
}
.nav-item[aria-current] .ico { color: var(--pulse); }
.nav-item[aria-current]::before {
  height: 18px;
  background: var(--pulse);
  box-shadow: var(--glow-pulse);
}

.rail-foot {
  margin-top: auto;
  display: flex;
  align-items: center;
  gap: var(--s-2);
  padding: var(--s-3) var(--s-3) 0;
  border-top: 1px solid var(--line-soft);
  color: var(--mist);
  font: 500 9.5px/1.5 var(--font-mono);
  letter-spacing: 0.14em;
  text-transform: uppercase;
}
.rail-foot .ico { color: var(--pulse); flex: none; }

/* ── Column, topbar, stage ── */
.column {
  position: relative;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow-x: clip;
}
/* Two hairline rings bleeding off the top right corner. */
.column::before, .column::after {
  content: "";
  position: absolute;
  border-radius: 50%;
  pointer-events: none;
}
.column::before {
  top: -240px;
  right: -280px;
  width: 680px;
  height: 680px;
  border: 1px solid rgba(110, 231, 183, 0.08);
  background: radial-gradient(closest-side, transparent 92%, rgba(110, 231, 183, 0.035) 99%, transparent);
}
.column::after {
  top: -130px;
  right: -170px;
  width: 400px;
  height: 400px;
  border: 1px solid rgba(241, 236, 226, 0.05);
}

.topbar {
  position: sticky;
  top: 0;
  z-index: 8;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--s-4);
  min-height: var(--topbar-h);
  padding: var(--s-2) var(--gutter);
  background: linear-gradient(180deg, rgba(10, 10, 15, 0.8), rgba(10, 10, 15, 0.62));
  -webkit-backdrop-filter: blur(22px) saturate(150%);
  backdrop-filter: blur(22px) saturate(150%);
  border-bottom: 1px solid rgba(255, 255, 255, 0.055);
}
.crumbs {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  min-width: 0;
  color: var(--mist);
  font: 500 11px/1.4 var(--font-mono);
  letter-spacing: 0.14em;
  text-transform: uppercase;
}
.crumbs a { color: var(--mist); text-decoration: none; }
.crumbs a:hover { color: var(--bone); }
.crumb-sep { color: var(--haze); }
.crumb-here { color: var(--bone); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.topbar-meta { display: flex; align-items: center; gap: var(--s-2); flex: none; }
.tz {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--line-1);
  border-radius: 999px;
  color: var(--mist);
  font: 500 10px/1.3 var(--font-mono);
  letter-spacing: 0.12em;
  text-transform: uppercase;
  white-space: nowrap;
}

.stage {
  position: relative;
  z-index: 1;
  width: 100%;
  max-width: calc(var(--stage-max) + 2 * var(--gutter));
  margin: 0 auto;
  padding: var(--s-7) var(--gutter) var(--s-9);
  flex: 1 0 auto;
}

.site-footer {
  position: relative;
  z-index: 1;
  width: 100%;
  max-width: calc(var(--stage-max) + 2 * var(--gutter));
  margin: 0 auto;
  padding: 0 var(--gutter) var(--s-6);
  color: var(--mist);
  font-size: 12.5px;
}
.site-footer p {
  padding-top: var(--s-4);
  border-top: 1px solid var(--line-soft);
}

/* ── Narrow screens: the rail becomes a top block with a scrollable nav strip ── */
@media (max-width: 760px) {
  .shell { grid-template-columns: minmax(0, 1fr); }
  .rail {
    position: relative;
    height: auto;
    gap: var(--s-3);
    padding: var(--s-4) 0 0;
    border-right: 0;
    border-bottom: 1px solid var(--line-soft);
    overflow: visible;
  }
  .brand { padding: 0 var(--s-4); }
  .rail-foot, .nav-label { display: none; }
  .nav {
    display: flex;
    gap: 2px;
    overflow-x: auto;
    padding: 0 var(--s-3) var(--s-3);
    scroll-snap-type: x proximity;
    scrollbar-width: none;
    -webkit-mask-image: linear-gradient(90deg, transparent, #000 16px, #000 calc(100% - 24px), transparent);
    mask-image: linear-gradient(90deg, transparent, #000 16px, #000 calc(100% - 24px), transparent);
  }
  .nav::-webkit-scrollbar { display: none; }
  .nav-group, .nav ul { display: flex; gap: 2px; }
  .nav-item { white-space: nowrap; scroll-snap-align: start; min-height: 34px; }
  .nav-item::before { left: 50%; top: auto; bottom: 1px; width: 0; height: 2px; transform: translateX(-50%); transition: width 0.3s var(--ease); }
  .nav-item:hover::before { width: 12px; height: 2px; }
  .nav-item[aria-current]::before { width: 18px; height: 2px; }
  .topbar { min-height: 52px; }
  .crumb-root, .crumb-root + .crumb-sep { display: none; }
  .stage { padding-top: var(--s-6); padding-bottom: var(--s-8); }
}
/* The read-only pill stays at every width; the topbar wraps instead. */
@media (max-width: 420px) {
  .topbar { flex-wrap: wrap; row-gap: 6px; padding-top: var(--s-2); padding-bottom: var(--s-2); }
  .topbar-meta { gap: 6px; }
}
`;
