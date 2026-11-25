/**
 * The style sheet both owner surfaces share (the record pages and the owner's page): reset,
 * type, links, focus, buttons, fields, cards, pills, touch sizes, reduced motion. Colours,
 * sizes and radii come from tokens.ts only. Borders, not shadows; one filled button per group
 * (`.btn-primary`); a state is always a word, its colour only repeats it.
 */
export const BASE_CSS = `
*, *::before, *::after { box-sizing: border-box; }
html {
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;
}
body {
  margin: 0;
  min-height: 100vh;
  background: var(--color-background-body);
  color: var(--color-text-primary);
  font-family: var(--font-family-body);
  font-size: var(--font-size-base);
  font-weight: var(--font-weight-normal);
  line-height: var(--text-body-leading);
}
h1, h2, h3 {
  margin: 0;
  color: var(--color-text-primary);
  font-weight: var(--font-weight-semibold);
  overflow-wrap: anywhere;
}
h1 {
  font-size: var(--font-size-2xl);
  line-height: var(--text-heading-1-leading);
  letter-spacing: -0.01em;
  unicode-bidi: isolate;
}
h2 { font-size: var(--font-size-lg); line-height: var(--text-heading-2-leading); }
p { margin: 0; }
b, strong { font-weight: var(--font-weight-semibold); }
small { font-size: var(--font-size-sm); }
pre, code, .mono { font-family: var(--font-family-code); font-size: 0.93em; }
.mono { font-variant-numeric: tabular-nums; }
a {
  color: var(--color-text-accent);
  text-decoration: underline;
  text-decoration-color: var(--color-icon-secondary);
  text-decoration-thickness: 1px;
  text-underline-offset: 0.2em;
  transition: text-decoration-color var(--duration-fast) var(--ease-standard);
}
a:hover { text-decoration-color: var(--color-text-accent); }

:focus:not(:focus-visible) { outline: none; }
:focus-visible {
  outline: var(--focus-outline-width) solid var(--color-accent);
  outline-offset: var(--focus-outline-offset);
  border-radius: var(--radius-inner);
}

button, .btn, summary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--spacing-2);
  min-height: var(--size-element-lg);
  padding: var(--spacing-1) var(--spacing-3);
  border: var(--border-width) solid var(--control-border);
  border-radius: var(--radius-element);
  background: var(--color-background-surface);
  color: var(--color-text-primary);
  font: inherit;
  font-weight: var(--font-weight-medium);
  line-height: 1.25;
  text-align: center;
  text-decoration: none;
  cursor: pointer;
  transition: background-color var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard);
}
button:hover, .btn:hover { border-color: var(--color-accent); }
button:active, .btn:active { background: var(--color-background-gray); }
button:focus-visible, .btn:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible { border-radius: var(--radius-element); }
button:disabled { color: var(--color-text-disabled); border-color: var(--color-border-emphasized); cursor: default; }
.btn-ghost { background: transparent; }
.btn-primary {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-on-accent);
}
.btn-primary:active { background: var(--color-text-secondary); }
.btn-primary:disabled {
  background: var(--color-background-gray);
  border-color: var(--color-background-gray);
  color: var(--color-text-disabled);
}
.btn-danger { color: var(--color-text-error); border-color: var(--color-error); }

input, select, textarea {
  width: 100%;
  min-width: 0;
  min-height: var(--size-element-lg);
  padding: var(--spacing-1) var(--spacing-3);
  border: var(--border-width) solid var(--control-border);
  border-radius: var(--radius-element);
  background: var(--color-background-surface);
  color: var(--color-text-primary);
  font: inherit;
}
textarea { min-height: 12rem; padding: var(--spacing-2) var(--spacing-3); resize: vertical; }
input[type="file"] { padding: var(--spacing-1); }
input::placeholder, textarea::placeholder { color: var(--color-text-secondary); opacity: 1; }

.panel, .card {
  min-width: 0;
  background: var(--color-background-surface);
  border: var(--border-width) solid var(--color-border-emphasized);
  border-radius: var(--radius-container);
}

.pill {
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  margin: 0 var(--spacing-1) 0 0;
  padding: 0.125rem var(--spacing-2);
  border-radius: var(--radius-full);
  background: var(--color-background-gray);
  color: var(--color-text-gray);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
  line-height: 1.35;
  white-space: nowrap;
  vertical-align: middle;
}
.pill:last-child { margin-right: 0; }
.pill-mint { background: var(--color-success-muted); color: var(--color-on-success-muted); }
.pill-copper { background: var(--color-warning-muted); color: var(--color-on-warning-muted); }
.pill-danger { background: var(--color-error-muted); color: var(--color-on-error-muted); }
.pill-flag { background: transparent; color: var(--color-text-secondary); box-shadow: inset 0 0 0 1px var(--color-border-emphasized); }

@media (pointer: coarse), (width < 768px) {
  button, .btn, summary, input, select { min-height: var(--spacing-11); }
  .pill { font-size: 0.8125rem; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation: none !important;
    transition-duration: 0.001ms !important;
    transition-delay: 0s !important;
    scroll-behavior: auto !important;
  }
}
`;
