import { PHOTO_STAGES } from "../../domain/office/vocabulary.js";
import type { JobRow } from "../../services/office/job_views.js";
import type { PhotoView } from "../../services/office/photos.js";
import {
	block,
	field,
	flags,
	label,
	note,
	pagehead,
	said,
} from "./components.js";
import type { Formatter } from "./format.js";
import { html, type SafeHtml } from "./html.js";
import { page } from "./layout.js";
import { jobTitle } from "./view_jobs.js";

/** A job's photos, newest first. They are shown only here, behind the inspection login. */

const stages = (chosen?: string): SafeHtml =>
	html`<select name="stage" aria-label="Stage">${PHOTO_STAGES.map((s) => (s === chosen ? html`<option value="${s}" selected>${label(s)}</option>` : html`<option value="${s}">${label(s)}</option>`))}</select>`;

export function photosPage(
	job: JobRow,
	photos: readonly PhotoView[],
	ready: boolean,
	fmt: Formatter,
): SafeHtml {
	const at = `/jobs/${job.id}/photos`;
	return page({
		title: "Photos",
		active: "/jobs",
		detail: true,
		fmt,
		body: html`${pagehead({
			title: html`Photos: ${jobTitle(job)}`,
			lede: html`<a href="/jobs/${job.id}">The job</a> for ${job.contact_name ?? "the contact"}.`,
		})}
${
	ready
		? html`<form class="desk-card" method="post" action="${at}" enctype="multipart/form-data"><p><input type="file" name="photo" accept="image/jpeg,image/png,image/webp" aria-label="Photo" required></p><p>${stages()}</p>${field(["caption", "caption, or empty"])}<button type="submit" class="btn-primary">Add the photo</button></form>`
		: note("No photo folder is set up.")
}
${photos.length === 0 ? html`<p class="note">No photos yet.</p>` : ""}
${photos.map((p) =>
	block(
		label(p.stage),
		html`<p>${fmt.time(p.created_at)} ${flags(p)}</p><p><img src="/job-photos/${p.id}" alt="${p.caption ?? label(p.stage)}" style="max-width:100%;height:auto" loading="lazy"></p><p>${p.caption === null ? "" : said(p.caption)}</p><form class="desk-actions" method="post" action="${at}/${p.id}/describe">${stages(p.stage)}${field(["caption", "caption", p.caption ?? ""])}<button type="submit">Save</button></form><form class="desk-actions" method="post" action="${at}/${p.id}/remove"><button type="submit">Remove</button></form>`,
	),
)}`,
	});
}
