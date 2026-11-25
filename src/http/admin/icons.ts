import { raw, type SafeHtml } from "./html.js";

/*
 * Inline icons: constant SVG markup written here, drawn with currentColor strokes on a
 * 24-unit grid. Every one is hidden from assistive technology and never focusable; none
 * references anything outside itself (no <use>, no <image>, no href).
 */
const PATHS = {
	home: '<path d="M4 10.8L12 4l8 6.8V19a1.2 1.2 0 0 1-1.2 1.2H5.2A1.2 1.2 0 0 1 4 19z"/><path d="M9.8 20v-5.6h4.4V20"/>',
	inbox:
		'<path d="M4 5.6h16a1 1 0 0 1 1 1v10.2a1 1 0 0 1-1 1h-9.2L6.6 21v-3.2H4a1 1 0 0 1-1-1V6.6a1 1 0 0 1 1-1z"/><path d="M7.6 10h8.8M7.6 13.4h5.4"/>',
	jobs: '<rect x="3.5" y="8" width="17" height="11.5" rx="2"/><path d="M9 8V6.2A1.7 1.7 0 0 1 10.7 4.5h2.6A1.7 1.7 0 0 1 15 6.2V8M3.5 13h17"/>',
	money:
		'<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6.2 9.2v.1M17.8 14.8v.1"/>',
	shop: '<path d="M5 10.4V19a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8.6"/><path d="M4.6 4.5h14.8l1.6 4.2a2.3 2.3 0 0 1-4.5.6 2.3 2.3 0 0 1-4.5 0 2.3 2.3 0 0 1-4.5 0 2.3 2.3 0 0 1-4.5-.6z"/><path d="M10 20v-5h4v5"/>',
	assistant:
		'<path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z"/><path d="M18.5 15.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z"/>',
	settings:
		'<circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2.2"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M18.4 5.6l-2.2 2.2M7.8 16.2l-2.2 2.2"/>',
	more: '<circle cx="5.5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="18.5" cy="12" r="1.2"/>',
	calls: '<path d="M2.5 12h3.5l2.5-6 4 13 3-9.5 1.8 2.5h4.2"/>',
	contacts:
		'<circle cx="12" cy="8.2" r="3.7"/><path d="M4.5 20.5c1.3-3.7 4.1-5.6 7.5-5.6s6.2 1.9 7.5 5.6"/>',
	leads:
		'<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.6"/><circle cx="12" cy="12" r="1.1"/>',
	appointments:
		'<rect x="3.5" y="5" width="17" height="15.5" rx="2.6"/><path d="M3.5 10h17M8.2 3v4M15.8 3v4"/>',
	tasks:
		'<rect x="3.5" y="3.5" width="17" height="17" rx="3.2"/><path d="M8 12.4l2.7 2.7L16.2 9.4"/>',
	products:
		'<path d="M12 3.2l8 4.4v8.8L12 20.8l-8-4.4V7.6z"/><path d="M4.3 7.7L12 12l7.7-4.3M12 12v8.6"/>',
	offers:
		'<path d="M3.5 12.2V4.6a1.1 1.1 0 0 1 1.1-1.1h7.6l8.3 8.3-8.7 8.7z"/><circle cx="8" cy="8" r="1.5"/>',
	chevron: '<path d="M9.5 6l6 6-6 6"/>',
	empty:
		'<path d="M3.5 13.5l2.8-7.4a1.6 1.6 0 0 1 1.5-1.1h8.4a1.6 1.6 0 0 1 1.5 1.1l2.8 7.4V18a1.6 1.6 0 0 1-1.6 1.6H5.1A1.6 1.6 0 0 1 3.5 18z"/><path d="M3.5 13.5h4.6l1.6 2.4h4.6l1.6-2.4h4.6"/>',
	alert:
		'<path d="M12 3.6l9 15.8H3z"/><path d="M12 10v4.2"/><circle cx="12" cy="17" r="0.4"/>',
	info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.2"/><circle cx="12" cy="7.9" r="0.4"/>',
	compass:
		'<circle cx="12" cy="12" r="8.5"/><path d="M15.6 8.4l-2 5.2-5.2 2 2-5.2z"/>',
	tombstone:
		'<path d="M6.5 20.5v-9a5.5 5.5 0 0 1 11 0v9z"/><path d="M4.5 20.5h15M10 12.5h4"/>',
	user: '<circle cx="12" cy="8.2" r="3.7"/><path d="M4.5 20.5c1.3-3.7 4.1-5.6 7.5-5.6s6.2 1.9 7.5 5.6"/>',
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName, size = 16): SafeHtml {
	return raw(
		`<svg class="ico ico-${name}" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${PATHS[name]}</svg>`,
	);
}
