/** Base layer: reset, type, links, focus, selection, scrollbars and the page atmosphere. */
export const BASE_CSS = `
*, *::before, *::after { box-sizing: border-box; }
html {
  font-size: 16px;
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
  scrollbar-color: var(--slate) transparent;
  scroll-padding-top: calc(var(--topbar-h) + var(--s-4));
}
body {
  margin: 0;
  min-height: 100vh;
  background: var(--obsidian);
  color: var(--body);
  font: 400 15px/1.6 var(--font-sans);
  font-feature-settings: "ss01", "cv11";
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  text-rendering: optimizeLegibility;
}
/* Atmosphere, behind everything: a fine 56px graph-paper grid masked toward the top ... */
body::before {
  content: "";
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  background-image:
    linear-gradient(rgba(255, 255, 255, 0.024) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.024) 1px, transparent 1px);
  background-size: 56px 56px, 56px 56px;
  background-position: -1px -1px;
  -webkit-mask-image: radial-gradient(ellipse 90% 80% at 50% 0%, #000 30%, transparent 86%);
  mask-image: radial-gradient(ellipse 90% 80% at 50% 0%, #000 30%, transparent 86%);
}
/* ... and two soft light sources: mint from the top right, copper from the bottom left. */
body::after {
  content: "";
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  background:
    radial-gradient(closest-side at 82% -6%, rgba(110, 231, 183, 0.1), transparent 70%),
    radial-gradient(closest-side at 6% 108%, rgba(251, 146, 60, 0.065), transparent 66%),
    radial-gradient(closest-side at 50% 120%, rgba(110, 231, 183, 0.025), transparent 70%);
}

h1, h2, h3 { color: var(--bone); font-family: var(--font-sans); margin: 0; }
h1 {
  font-size: clamp(28px, 2.4vw + 14px, 38px);
  font-weight: 760;
  letter-spacing: -0.024em;
  line-height: 1.06;
  overflow-wrap: anywhere;
  unicode-bidi: isolate;
}
h2 { font-size: 17px; font-weight: 640; letter-spacing: -0.012em; line-height: 1.3; }
p { margin: 0; }
b, strong { font-weight: 640; color: var(--bone); }
small { font-size: inherit; }

a {
  color: var(--bone);
  text-decoration: underline;
  text-decoration-color: rgba(110, 231, 183, 0.34);
  text-decoration-thickness: 1px;
  text-underline-offset: 0.24em;
  transition: color 0.2s ease, text-decoration-color 0.2s ease;
}
a:hover { text-decoration-color: var(--pulse); }

:focus { outline: none; }
:focus-visible {
  outline: 2px solid var(--pulse);
  outline-offset: 2px;
}
/* Inside a clipped panel the ring is drawn inward so it is never cut off. */
.scroll:focus-visible { outline-offset: -2px; border-radius: var(--r-lg); }
::selection { background: rgba(110, 231, 183, 0.28); color: var(--bone); }

* { scrollbar-width: thin; scrollbar-color: var(--slate) transparent; }
::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb {
  background-color: var(--slate);
  border: 3px solid transparent;
  border-radius: 999px;
  background-clip: padding-box;
}
::-webkit-scrollbar-thumb:hover { background-color: var(--haze); }
::-webkit-scrollbar-corner { background: transparent; }

.mono {
  font-family: var(--font-mono);
  font-size: 0.86em;
  letter-spacing: 0;
  font-variant-numeric: tabular-nums;
}
.copy { -webkit-user-select: all; user-select: all; cursor: text; }

.skip {
  position: absolute;
  z-index: 100;
  left: var(--s-4);
  top: -80px;
  padding: var(--s-2) var(--s-4);
  border-radius: var(--r-btn);
  background: var(--bone);
  color: var(--obsidian);
  font: 600 14px/1.4 var(--font-sans);
  text-decoration: none;
  transition: top 0.25s var(--ease);
}
.skip:focus-visible { top: var(--s-4); }

/*
 * Caller-controlled text in blocks of definite width: long words wrap, and a direction
 * override stays inside its element. Table cells use break-word instead (data.ts).
 */
dd, .turn p, .feed-what, .lede, .tl-action, .tl-meta .mono, .empty-text, .note span, .crumb-here, .kv {
  overflow-wrap: anywhere;
  unicode-bidi: isolate;
}
`;
