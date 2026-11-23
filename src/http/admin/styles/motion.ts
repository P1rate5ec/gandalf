/**
 * Motion: one easing (cubic-bezier(0.16, 1, 0.3, 1), var(--ease)). A tool navigated all
 * day, so the shell (rail, topbar, footer) never animates between pages; only the main
 * content enters, and all of it is done within 420 ms: each item 280 ms, at most 140 ms
 * of stagger, a rise of 8px and a blur of 4px. The page-head rule gets one light sweep.
 * The hidden state lives only in a keyframe's `from`; entries fill `backwards` only, so a
 * finished animation leaves no transform or filter behind (either would make the element
 * the containing block of sticky children). Everything stops under reduced motion.
 */
export const MOTION_CSS = `
@keyframes rise {
  from { opacity: 0; transform: translateY(8px); filter: blur(4px); }
  to { opacity: 1; transform: none; filter: none; }
}
@keyframes settle {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: none; }
}
@keyframes sweep {
  from { background-position: -60% 0, 0 0; }
  to { background-position: 260% 0, 0 0; }
}
@keyframes breathe {
  0% { box-shadow: 0 0 0 0 rgba(228, 245, 122, 0.45), var(--glow-pulse); }
  70% { box-shadow: 0 0 0 9px rgba(228, 245, 122, 0), var(--glow-pulse); }
  100% { box-shadow: 0 0 0 0 rgba(228, 245, 122, 0), var(--glow-pulse); }
}

.stage > * { animation: rise 0.28s var(--ease) backwards; }
.stage > :nth-child(2) { animation-delay: 35ms; }
.stage > :nth-child(3) { animation-delay: 70ms; }
.stage > :nth-child(4) { animation-delay: 105ms; }
.stage > :nth-child(n + 5) { animation-delay: 140ms; }

.stage .stats-hero .stat { animation: settle 0.28s var(--ease) backwards; }
.stage .stats-hero .stat:nth-child(2) { animation-delay: 35ms; }
.stage .stats-hero .stat:nth-child(3) { animation-delay: 70ms; }
.stage .stats-hero .stat:nth-child(4) { animation-delay: 105ms; }

.stage .pagehead::after { animation: sweep 0.28s var(--ease) 0.14s backwards; }

/* The one ambient loop: the brand's live dot breathes. */
.brand-mark { animation: breathe 2.4s ease-out infinite; }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.001ms !important;
    animation-delay: 0s !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.001ms !important;
    transition-delay: 0s !important;
    scroll-behavior: auto !important;
  }
  .feed-row:hover, .stat:hover, .btn:hover { transform: none; }
  .nav-item:hover .ico, .feed-row:hover .chev { transform: none; }
}
`;
