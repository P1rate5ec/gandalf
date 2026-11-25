/**
 * Print: a light page on paper. One blanket rule makes every text colour dark on white (a
 * span that sets its own colour on screen cannot escape it); muted text prints dark grey;
 * pills print as outlined text without their tint. The pairs are `PRINT_PAIRS` in
 * `src/domain/design/contrast.ts`.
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
  }
  .cell-sub, .th-sub, .kv, .h1-meta, caption .count, .hint, .tl-meta, .site-footer {
    color: #444444 !important;
  }
  html, body { background: #fff !important; font-size: 10.5pt; }
  .skip, .rail, .bar, .tabs, .back, .chev, .message-mark, button { display: none !important; }
  .topbar { position: static; min-height: 0; border: 0; background: none; }
  .shell, .column { display: block; }
  .stage, .site-footer { max-width: none; padding: 0; }
  .panel, .card, .empty, .turn, .note, .desk-card, dl.facts, .table-panel tr, .avatar {
    background: #fff !important;
    border: 1px solid #bbb !important;
  }
  a { text-decoration: underline; text-decoration-color: #888; }
  .pill { background: #fff !important; border: 1px solid #666 !important; }
  .scroll { overflow: visible; }
  table { min-width: 0 !important; }
  thead th { background: #f0f0f0 !important; }
  tbody td { border-bottom: 1px solid #ddd; }
  .turn { max-width: 100%; }
  .turn-assistant { border-left: 3px solid #111 !important; }
  details.more::details-content { content-visibility: visible; block-size: auto; }
  details.more > summary { border: 0; padding: 0; }
  tr, .turn, .tl-item, .feed-row { break-inside: avoid; }
  .block { break-inside: auto; margin-top: 16pt; }
}
`;
