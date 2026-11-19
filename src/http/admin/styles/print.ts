/**
 * Print: a light page, no atmosphere, no glass, no glow; tables and threads stay legible.
 * One blanket rule makes every text colour dark on white (a span that sets its own
 * colour on screen cannot escape it); muted text prints dark grey; pills print as outlined
 * text without their tint. The pairs are in `contrast.ts` ("print ...").
 */
export const PRINT_CSS = `
@media print {
  :root { color-scheme: light; }
  *, *::before, *::after {
    color: #111111 !important;
    animation: none !important;
    transition: none !important;
    box-shadow: none !important;
    text-shadow: none !important;
    -webkit-backdrop-filter: none !important;
    backdrop-filter: none !important;
  }
  .cell-sub, .th-sub, .kv, .eyebrow, .h1-meta, caption .count, .hint, .stat small, .tl-meta, .site-footer {
    color: #444444 !important;
  }
  html, body { background: #fff !important; font-size: 10.5pt; }
  body::before, body::after, .column::before, .column::after,
  .skip, .nav, .rail-foot, .topbar, .chev, .empty-mark, .message-mark,
  .eyebrow::before, .brand-mark { display: none !important; }
  .shell, .column { display: block; }
  .rail { position: static; height: auto; padding: 0 0 8pt; border: 0; background: none; }
  .stage, .site-footer { max-width: none; padding: 0; }
  .panel, .hud, .stat, .empty, .turn, .note, .metric-strip li, .kbd, dl.facts dd.copy, .chip, .kv,
  .table-panel tr, .avatar {
    background: #fff !important;
    border: 1px solid #bbb !important;
  }
  a { text-decoration: underline; text-decoration-color: #888; }
  .pill { background: #fff !important; border: 1px solid #666 !important; }
  .pill::before { background: #111 !important; }
  .scroll { max-height: none; overflow: visible; }
  table { min-width: 0 !important; }
  thead th { position: static; background: #f0f0f0 !important; }
  tbody td { border-bottom: 1px solid #ddd; }
  tbody td:first-child::after, .feed-row::before, .stat::before, .stat::after, .pagehead::after { display: none !important; }
  .call-grid { display: block; }
  .call-side { position: static; display: block; margin-bottom: 12pt; }
  .turn { max-width: 100%; }
  .turn-assistant { border-left: 3px solid #111 !important; }
  tr, .turn, .tl-item, .stat, .feed-row { break-inside: avoid; }
  .block { break-inside: auto; margin-top: 16pt; }
}
`;
