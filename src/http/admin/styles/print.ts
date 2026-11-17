/** Print: a light page, no atmosphere, no glass, no glow; tables and threads stay legible. */
export const PRINT_CSS = `
@media print {
  :root { color-scheme: light; }
  *, *::before, *::after {
    animation: none !important;
    transition: none !important;
    box-shadow: none !important;
    text-shadow: none !important;
    -webkit-backdrop-filter: none !important;
    backdrop-filter: none !important;
  }
  html, body { background: #fff !important; color: #111 !important; font-size: 10.5pt; }
  body::before, body::after, .column::before, .column::after,
  .skip, .nav, .rail-foot, .topbar, .chev, .empty-mark, .message-mark,
  .eyebrow::before, .brand-mark { display: none !important; }
  .shell, .column { display: block; }
  .rail { position: static; height: auto; padding: 0 0 8pt; border: 0; background: none; }
  .brand-word, .brand-sub { color: #111; }
  .stage, .site-footer { max-width: none; padding: 0; }
  .panel, .stat, .empty, .turn, .note, .metric-strip li, .kbd, dl.facts dd.copy, .chip {
    background: #fff !important;
    border: 1px solid #bbb !important;
    color: #111 !important;
  }
  h1, h2, h1 a, h2 a, b, strong, td, td a, th, dt, dd, caption, .lede, .hint, .turn p,
  .turn-head, .turn-head b, .feed-row, .feed-row span, .tl-action, .tl-meta, time,
  .stat span, .stat small, .metric-strip span, .site-footer, .empty-text { color: #111 !important; }
  a { text-decoration: underline; text-decoration-color: #888; }
  .pill { background: #fff !important; border: 1px solid #888 !important; color: #111 !important; }
  .pill::before { background: #111 !important; }
  .scroll { max-height: none; overflow: visible; }
  table { min-width: 0 !important; }
  thead th { position: static; background: #f0f0f0 !important; color: #111 !important; }
  tbody td { border-bottom: 1px solid #ddd; }
  tbody td:first-child::before, .feed-row::before, .stat::before, .stat::after, .pagehead::after { display: none !important; }
  .call-grid { display: block; }
  .call-side { position: static; display: block; margin-bottom: 12pt; }
  .turn { max-width: 100%; }
  .turn-assistant { border-left: 3px solid #111 !important; }
  tr, .turn, .tl-item, .stat, .feed-row { break-inside: avoid; }
  .block { break-inside: auto; margin-top: 16pt; }
}
`;
