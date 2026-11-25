/**
 * Shell layer: the top bar, the rail of places (desk), the tabs of a place, the page, the
 * footer and the bottom bar (phone). No part of it scrolls sideways; tabs wrap.
 */
export const SHELL_CSS = `
.topbar {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  min-height: var(--topbar-h);
  background: var(--color-background-body);
  border-bottom: var(--border-width) solid var(--color-border-emphasized);
}
.brand {
  flex: none;
  width: var(--rail-w);
  padding: 0 var(--spacing-6);
  font-size: var(--font-size-lg);
  font-weight: var(--font-weight-semibold);
  letter-spacing: -0.01em;
}
.brand a { display: inline-flex; align-items: center; min-height: var(--size-element-lg); text-decoration: none; }
.back { min-width: 0; padding: 0 var(--gutter); }
.back a {
  display: inline-flex;
  align-items: center;
  gap: var(--spacing-1);
  min-height: var(--size-element-lg);
  color: var(--color-text-secondary);
  font-weight: var(--font-weight-medium);
  text-decoration: none;
}
.back a:hover { color: var(--color-text-primary); }
.back .ico { transform: rotate(180deg); }

.shell { display: grid; grid-template-columns: var(--rail-w) minmax(0, 1fr); }
.rail {
  position: sticky;
  top: var(--topbar-h);
  height: calc(100vh - var(--topbar-h));
  padding: var(--spacing-4) var(--spacing-3);
  overflow-y: auto;
  border-right: var(--border-width) solid var(--color-border-emphasized);
}
.rail ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--spacing-1); }
.rail ul + ul {
  margin-top: var(--spacing-4);
  padding-top: var(--spacing-4);
  border-top: var(--border-width) solid var(--color-border-emphasized);
}
.rail a {
  display: flex;
  align-items: center;
  gap: var(--spacing-3);
  min-height: var(--size-element-lg);
  padding: 0 var(--spacing-3);
  border-radius: var(--radius-element);
  color: var(--color-text-secondary);
  font-weight: var(--font-weight-medium);
  text-decoration: none;
  transition: background-color var(--duration-fast) var(--ease-standard);
}
.rail a:hover { background: var(--color-overlay-hover); color: var(--color-text-primary); }
.rail a[aria-current] { background: var(--color-accent-muted); color: var(--color-text-primary); font-weight: var(--font-weight-semibold); }
.rail a:focus-visible, .tabs a:focus-visible { border-radius: var(--radius-element); outline-offset: 0; }

.column { min-width: 0; display: flex; flex-direction: column; min-height: calc(100vh - var(--topbar-h)); }
.tabs { width: 100%; max-width: calc(var(--stage-max) + 2 * var(--gutter)); padding: var(--spacing-4) var(--gutter) 0; }
.tabs ul { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--spacing-1); }
.tabs a {
  display: flex;
  align-items: center;
  min-height: var(--size-element-lg);
  padding: 0 var(--spacing-3);
  border: var(--border-width) solid transparent;
  border-radius: var(--radius-element);
  color: var(--color-text-secondary);
  font-weight: var(--font-weight-medium);
  text-decoration: none;
  transition: background-color var(--duration-fast) var(--ease-standard);
}
.tabs a:hover { background: var(--color-overlay-hover); color: var(--color-text-primary); }
.tabs a[aria-current] {
  background: var(--color-background-surface);
  border-color: var(--color-border-emphasized);
  color: var(--color-text-primary);
  font-weight: var(--font-weight-semibold);
}

.stage {
  width: 100%;
  max-width: calc(var(--stage-max) + 2 * var(--gutter));
  padding: var(--spacing-6) var(--gutter) var(--spacing-12);
  flex: 1 0 auto;
}
.site-footer {
  width: 100%;
  max-width: calc(var(--stage-max) + 2 * var(--gutter));
  padding: 0 var(--gutter) var(--spacing-6);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}
.site-footer div {
  display: flex;
  flex-wrap: wrap;
  gap: var(--spacing-1) var(--spacing-6);
  padding-top: var(--spacing-4);
  border-top: var(--border-width) solid var(--color-border-emphasized);
}
.bar { display: none; }

@media (pointer: coarse), (width < 768px) {
  .rail a, .tabs a, .brand a, .back a { min-height: var(--spacing-11); }
}
@media (width < 768px) {
  .rail { display: none; }
  .shell { grid-template-columns: minmax(0, 1fr); }
  .topbar { justify-content: space-between; gap: var(--spacing-3); padding: 0 var(--gutter); }
  .brand { width: auto; padding: 0; }
  .back { padding: 0; order: -1; }
  .back + .brand { display: none; }
  .tabs { padding-top: var(--spacing-3); }
  .stage { padding-top: var(--spacing-5); padding-bottom: var(--spacing-8); }
  .site-footer { padding-bottom: calc(var(--bar-h) + var(--spacing-6)); }
  .bar {
    display: block;
    position: fixed;
    z-index: 20;
    left: 0;
    right: 0;
    bottom: 0;
    padding-bottom: env(safe-area-inset-bottom, 0px);
    background: var(--color-background-surface);
    border-top: var(--border-width) solid var(--color-border-emphasized);
  }
  .bar ul { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); }
  .bar a {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.125rem;
    min-height: 3.75rem;
    color: var(--color-text-secondary);
    font-size: 0.75rem;
    font-weight: var(--font-weight-medium);
    line-height: 1.25;
    text-decoration: none;
  }
  .bar a[aria-current] { color: var(--color-text-primary); font-weight: var(--font-weight-bold); }
  .bar .ico-wrap {
    display: grid;
    place-items: center;
    width: 3.25rem;
    height: 1.75rem;
    border-radius: var(--radius-full);
  }
  .bar a[aria-current] .ico-wrap { background: var(--color-accent-muted); }
  .bar a:focus-visible { outline-offset: -3px; }
}
`;
