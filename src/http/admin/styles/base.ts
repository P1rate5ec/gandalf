/** Base layer of the record pages: what the owner's page does not share. */
export const ADMIN_BASE_CSS = `
:root {
  --rail-w: 14.5rem;
  --stage-max: 70rem;
  --gutter: var(--spacing-8);
  --topbar-h: 3.5rem;
  --bar-h: 0rem;
}
html {
  scroll-padding-top: calc(var(--topbar-h) + var(--spacing-4));
  scroll-padding-bottom: calc(var(--bar-h) + var(--spacing-6));
}
.copy { -webkit-user-select: all; user-select: all; cursor: text; }
.ico { flex: none; }

.skip {
  position: absolute;
  z-index: 100;
  left: var(--spacing-4);
  top: -5rem;
  padding: var(--spacing-2) var(--spacing-4);
  border-radius: var(--radius-element);
  background: var(--color-accent);
  color: var(--color-on-accent);
  font-weight: var(--font-weight-medium);
  text-decoration: none;
}
.skip:focus-visible { top: var(--spacing-2); }

/*
 * Caller-controlled text in blocks of definite width: long words wrap, and a direction
 * override stays inside its element. Table cells use break-word instead (data.ts).
 */
dd, .said, .turn p, .feed-what, .lede, .tl-action, .tl-meta .mono, .empty-text, .note span, .kv, .desk-card p, .place-list p {
  overflow-wrap: anywhere;
  unicode-bidi: isolate;
}
@media (width < 768px) {
  :root { --gutter: var(--spacing-4); --topbar-h: 3.25rem; --bar-h: calc(3.75rem + env(safe-area-inset-bottom, 0px)); }
}
`;
