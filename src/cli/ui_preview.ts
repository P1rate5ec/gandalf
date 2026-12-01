/**
 * `pnpm ui:preview`, step 2 of 2: renders every inspection page from the data step's
 * snapshot (src/cli/ui_preview_data.ts) and writes them as static files that link to one
 * another, so the set can be opened and clicked through from disk.
 * The office's and the shop's made-up records (ui_preview_rows.ts) are written here, in memory
 * only: owner services may not be reached from the data step, which plays the receptionist.
 * It calls the same render functions the routes call (src/http/admin/pages.ts); the approvals page
 * (approvals.html) gets the messages that wait through the port the server gets (message_port.ts).
 * One made-up automatic message that was made and has no delivery record (seedPreviewMessage) is
 * seeded with them, so the clock's pages show what such a row says ("Prepared"). It starts
 * no server and opens no socket, and it has no login: it never loads the server, its
 * authentication or the login file.
 * It refuses a snapshot the data step did not write (no provenance marker), a file that is
 * not a snapshot, an output folder it did not write (no `.ui-preview` marker) and any
 * symbolic link; it writes the pages 0600 into a 0700 folder. These guard against a
 * mistake, not against someone with access to the files.
 * Usage: tsx src/cli/ui_preview.ts [--snapshot <file>] [--out <dir>]
 */
import { createHash, randomUUID } from "node:crypto";
import {
	chmod,
	lstat,
	mkdir,
	readdir,
	readFile,
	unlink,
	writeFile,
} from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ManualClock } from "../adapters/clock/manual.js";
import { RandomIdGenerator } from "../adapters/ids/random.js";
import { SequentialIdGenerator } from "../adapters/ids/sequential.js";
import { parseBusinessConfig } from "../config/business.js";
import { contacts, followUpOutbox, followUpQueue } from "../db/schema.js";
import { openSnapshotDatabase } from "../db/template.js";
import { createFormatter } from "../http/admin/format.js";
import type { SafeHtml } from "../http/admin/html.js";
import {
	type PageContext,
	renderAppointments,
	renderAssistant,
	renderCall,
	renderCalls,
	renderContact,
	renderContacts,
	renderFollowUps,
	renderFunctions,
	renderHold,
	renderLeads,
	renderMessage,
	renderMore,
	renderOffers,
	renderOverview,
	renderProducts,
	renderSettings,
	renderTasks,
	renderUnanswered,
	renderUrgent,
} from "../http/admin/pages.js";
import { renderApprovals } from "../http/admin/pages_approvals.js";
import {
	OFFICE_DETAIL_PAGES,
	OFFICE_FORM_PAGES,
	OFFICE_LIST_PAGES,
} from "../http/admin/pages_office.js";
import {
	renderBuying,
	renderInquiries,
	renderInquiry,
	renderResaleDesk,
	renderSales,
	renderStock,
	renderStockItem,
} from "../http/admin/pages_resale.js";
import { deskPage } from "../http/admin/view_desk.js";
import type { ServiceDeps } from "../services/deps.js";
import { recordInboundMessage } from "../services/follow_ups/inbound_messages.js";
import { raiseFollowUpTask } from "../services/follow_ups/owner_tasks.js";
import {
	listCallRows,
	listContactRows,
	listTaskRows,
} from "../services/inspection.js";
import { changeOrdersOf } from "../services/office/change_orders.js";
import { listEstimates } from "../services/office/estimate_views.js";
import { listInvoices } from "../services/office/invoices.js";
import { listJobs } from "../services/office/job_views.js";
import { listSuppliers } from "../services/office/suppliers.js";
import { HOLD_REASONS } from "../services/office/task_acts.js";
import { listUrgent } from "../services/office/urgent_close.js";
import { listConversations } from "../services/resale/conversations.js";
import { listStock } from "../services/resale/stock.js";
import { messagePort } from "./message_port.js";
import { runCli } from "./run_cli.js";
import { CLOCK_STATES, seedPreviewRows } from "./ui_preview_rows.js";
import {
	DEFAULT_OUT,
	DEFAULT_SNAPSHOT,
	MARKER_FILE,
	PREVIEW_LOCALE,
	PREVIEW_PROVENANCE,
	previewNow,
} from "./ui_preview_settings.js";

export { MARKER_FILE };

const NOT_FOUND = "not-found.html";
const LIST_FILES: Readonly<Record<string, string>> = {
	"/": "index.html",
	"/calls": "calls.html",
	"/contacts": "contacts.html",
	"/leads": "leads.html",
	"/appointments": "appointments.html",
	"/approvals": "approvals.html",
	"/tasks": "tasks.html",
	"/products": "products.html",
	"/offers": "offers.html",
	"/desk": "desk.html",
	"/functions": "functions.html",
	"/follow-ups": "follow-ups.html",
	"/resale": "resale.html",
	"/resale/stock": "resale-stock.html",
	"/resale/inquiries": "resale-inquiries.html",
	"/resale/buying": "resale-buying.html",
	"/resale/sales": "resale-sales.html",
	"/assistant": "assistant.html",
	"/unanswered": "unanswered.html",
	"/more": "more.html",
	"/settings": "settings.html",
	...Object.fromEntries(OFFICE_LIST_PAGES.map((p) => [p.path, p.file])),
};
/** Only files this command writes are ever replaced or removed in the output folder. */
const OWN_FILE =
	/^(?:index|approvals|calls|call-\d+|contacts|contact-\d+|leads|appointments|tasks|products|offers|desk|(?:functions|follow-ups)(?:-(?:test-mode|sending-on|late))?|resale|resale-(?:stock|inquiries|buying|sales)|assistant|unanswered|more|settings|money|estimates|jobs|invoices|suppliers|price-book|price-book-import|(?:estimates|suppliers|invoices)-new|(?:estimate|job|change-order|invoice|supplier|stock|inquiry|urgent|hold)-\d+(?:-[a-z]+(?:-[a-z]+)?)?|not-found)\.html$/;

/** Rewrites every server path in an href to the file that holds that page. */
function rewriteLinks(
	page: string,
	files: ReadonlyMap<string, string>,
): string {
	return page.replace(
		/(\shref=")([^"]*)(")/g,
		(_m, open, href: string, close) => {
			if (href.startsWith("#")) return `${open}${href}${close}`;
			const path = href.split("?")[0] ?? href;
			return `${open}${files.get(path) ?? NOT_FOUND}${close}`;
		},
	);
}

/** A refusal: one line for the terminal, never a path or a stack. */
class Refused extends Error {}

const MARKER_HEAD =
	"# Written by pnpm ui:preview. Its next run replaces exactly the files listed here.";

/**
 * Makes `outDir` ready to receive the pages named in `names`, or refuses. All-or-nothing:
 * every check runs before anything is deleted, so a refusal leaves the folder byte for
 * byte as it was. A missing folder is created (0700). An existing one must be a real
 * folder with no symbolic link in it, and either empty or the preview's own: it holds the
 * marker, the marker lists only names the preview writes, and no name this run writes
 * exists unless the marker lists it. Then only the listed files (and the marker) go.
 */
export async function prepareOutDir(
	outDir: string,
	names: readonly string[],
): Promise<void> {
	const info = await lstat(outDir).catch((error: NodeJS.ErrnoException) => {
		if (error.code === "ENOENT") return null;
		throw error;
	});
	if (info === null) {
		await mkdir(outDir, { recursive: true, mode: 0o700 });
		await chmod(outDir, 0o700);
		return;
	}
	if (info.isSymbolicLink())
		throw new Refused("the output folder is a symbolic link");
	if (!info.isDirectory()) throw new Refused("the output path is not a folder");
	const entries = await readdir(outDir, { withFileTypes: true });
	if (entries.some((e) => e.isSymbolicLink()))
		throw new Refused("the output folder holds a symbolic link");
	const byName = new Map(entries.map((e) => [e.name, e]));
	let own: string[] = [];
	const marker = byName.get(MARKER_FILE);
	if (marker !== undefined) {
		if (!marker.isFile()) throw new Refused("the preview marker is not a file");
		own = (await readFile(join(outDir, MARKER_FILE), "utf8"))
			.split("\n")
			.filter((line) => line !== "" && !line.startsWith("#"));
		if (!own.every((name) => OWN_FILE.test(name)))
			throw new Refused(
				"the preview marker lists a file the preview never writes",
			);
		own.push(MARKER_FILE);
	} else if (entries.length > 0) {
		throw new Refused(
			"the output folder is not empty and was not written by ui:preview (no .ui-preview marker); choose a new or empty folder",
		);
	}
	const listed = new Set(own);
	for (const name of [...names, MARKER_FILE]) {
		if (byName.has(name) && !listed.has(name))
			throw new Refused(
				"a page would replace a file the preview did not write (not in its .ui-preview list)",
			);
	}
	const doomed = own.filter((name) => byName.has(name));
	if (doomed.some((name) => byName.get(name)?.isFile() !== true))
		throw new Refused(
			"the output folder holds a non-file under a preview name",
		);
	for (const name of doomed) await unlink(join(outDir, name));
	await chmod(outDir, 0o700);
}

interface RecordPage {
	readonly path: string;
	readonly file: string;
	readonly render: () => Promise<SafeHtml | undefined>;
}

/** The records of the office and the shop, and the forms opened from them, as the routes show them. */
async function recordPages(ctx: PageContext): Promise<RecordPage[]> {
	const { services } = ctx;
	const jobs = await listJobs(services);
	const orders = (
		await Promise.all(jobs.map((job) => changeOrdersOf(services, job.id)))
	).flat();
	const priced = await listEstimates(services);
	const closed = new Set(
		priced.filter((row) => row.state === "accepted").map((row) => row.id),
	);
	const ids: Readonly<Record<string, readonly string[]>> = {
		estimates: priced.map((row) => row.id),
		jobs: jobs.map((row) => row.id),
		"change-orders": orders.map((row) => row.id),
		invoices: (await listInvoices(services)).map((row) => row.id),
		suppliers: (await listSuppliers(services)).map((row) => row.id),
	};
	const out: RecordPage[] = [];
	for (const { path, render } of OFFICE_DETAIL_PAGES) {
		const [, list = "", , form] = path.split("/");
		// A print page is a customer's sheet, not a page of the shell.
		if (form === "print") continue;
		for (const [i, id] of (ids[list] ?? []).entries()) {
			// No page links to a new version of an estimate that is accepted.
			if (form === "revise" && closed.has(id)) continue;
			out.push({
				path: path.replace(":id", id),
				file: `${list.slice(0, -1)}-${i + 1}${form === undefined ? "" : `-${form}`}.html`,
				render: () => render(ctx, id),
			});
		}
	}
	for (const { path, render } of OFFICE_FORM_PAGES)
		out.push({
			path,
			file: `${path.slice(1).replace("/", "-")}.html`,
			render: async () => render(ctx),
		});
	for (const [i, { item }] of (await listStock(services)).entries())
		out.push({
			path: `/resale/stock/${item.id}`,
			file: `stock-${i + 1}.html`,
			render: () => renderStockItem(ctx, item.id),
		});
	const talks = await listConversations(services);
	for (const [i, { conversation }] of talks.entries())
		out.push({
			path: `/resale/inquiries/${conversation.id}`,
			file: `inquiry-${i + 1}.html`,
			render: () => renderInquiry(ctx, conversation.id),
		});
	return out;
}

/**
 * One made-up automatic message that was made and has no delivery record, so the clock's
 * pages show what such a row says ("Prepared", FL-119). Its key names the preview, and it
 * was sent in the preview's world: nothing is waiting here for a worker to pick up.
 */
async function seedPreviewMessage(deps: ServiceDeps): Promise<void> {
	const demo = (
		await deps.db
			.select({
				id: contacts.id,
				phone: contacts.phoneE164,
				name: contacts.fullName,
			})
			.from(contacts)
	).find((one) => one.name === "Demo Customer Four");
	if (demo === undefined) throw new Error("preview rows: no demo contact");
	const made = new Date(deps.clock.now().getTime() - 3 * 3_600_000);
	const queueId = randomUUID();
	const body =
		"Demo message: the words a missed-call text-back would carry. Made up for the preview.";
	const sha = createHash("sha256").update(body).digest("hex");
	await deps.db.insert(followUpQueue).values({
		id: queueId,
		triggerId: "missed_call",
		functionNumber: 1,
		switchKey: "automations.f01_missed_call_text_back.enabled",
		idempotencyKey: `preview:${queueId}`,
		contactRef: demo.id,
		contactId: demo.id,
		sourceId: randomUUID(),
		subjectId: randomUUID(),
		occurrence: "1",
		channel: "sms",
		address: demo.phone ?? "+12025550104",
		dueAt: made,
		state: "sent",
		attempts: 1,
		claims: 1,
		payloadSha256: sha,
		sentAt: made,
		createdAt: made,
		updatedAt: made,
	});
	await deps.db.insert(followUpOutbox).values({
		id: randomUUID(),
		queueId,
		triggerId: "missed_call",
		contactId: demo.id,
		channel: "sms",
		toAddress: demo.phone ?? "+12025550104",
		body,
		payloadHash: sha,
		idempotencyKey: `preview:${queueId}`,
		simulated: true,
		deliveredAt: made,
	});
}

/**
 * F-03a: one made-up message that may be a STOP, and the hold the follow-ups would raise over it,
 * so the hold's page (hold-1.html) shows what it says. Written in memory, as the rows above.
 */
async function seedPreviewHold(deps: ServiceDeps): Promise<void> {
	const demo = (
		await deps.db
			.select({
				id: contacts.id,
				phone: contacts.phoneE164,
				name: contacts.fullName,
			})
			.from(contacts)
	).find((one) => one.name === "Demo Customer Four");
	if (demo === undefined || demo.phone === null)
		throw new Error("preview rows: no demo contact with a number");
	await recordInboundMessage(deps, {
		channel: "sms",
		provider: "simulated",
		provider_message_id: "preview-hold",
		from: demo.phone,
		body: "Can you stop by Friday?",
	});
	await raiseFollowUpTask(deps, {
		dedupe_key:
			"claim:review_after_completion:subject:preview:opt_out_uncertain",
		reason: "opt_out_uncertain",
		title: "Follow-up held: a message may be a STOP. Clear it or opt them out",
		detail: "opt_out_uncertain",
		urgent: false,
		contact_id: demo.id,
	});
}

/** Renders every page; returns file name and content, in writing order. */
async function renderPreviewPages(
	services: ServiceDeps,
	clock: ManualClock,
): Promise<[string, string][]> {
	const ctx: PageContext = {
		services,
		fmt: createFormatter(services.config, services.clock),
	};
	const callRows = (await listCallRows(services, { limit: 200 })).rows;
	const contactRows = await listContactRows(services);
	const files = new Map(Object.entries(LIST_FILES));
	for (const [i, c] of callRows.entries())
		files.set(`/calls/${c.id}`, `call-${i + 1}.html`);
	for (const [i, c] of contactRows.entries())
		files.set(`/contacts/${c.id}`, `contact-${i + 1}.html`);
	const records = await recordPages(ctx);
	for (const { path, file } of records) files.set(path, file);
	// F-03a: the second page of each urgent item, and the page of each held STOP.
	const urgent = (await listUrgent(services)).map((item, i) => ({
		ref: item.ref,
		file: `urgent-${i + 1}.html`,
	}));
	for (const { ref, file } of urgent)
		files.set(`/urgent/${ref.kind}/${ref.id}`, file);
	const holds = (await listTaskRows(services))
		.filter(
			(row) =>
				(row.status === "open" || row.status === "in_progress") &&
				row.hold_reason !== null &&
				(HOLD_REASONS as readonly string[]).includes(row.hold_reason),
		)
		.map((row, i) => ({ id: row.id, file: `hold-${i + 1}.html` }));
	for (const { id, file } of holds) files.set(`/tasks/${id}/hold`, file);
	const pages: [string, SafeHtml | undefined][] = [
		["index.html", await renderOverview(ctx)],
		["calls.html", await renderCalls(ctx)],
		["contacts.html", await renderContacts(ctx)],
		["leads.html", await renderLeads(ctx)],
		["appointments.html", await renderAppointments(ctx)],
		[
			"approvals.html",
			await renderApprovals({ ...ctx, messages: messagePort(services) }),
		],
		["tasks.html", await renderTasks(ctx)],
		["products.html", await renderProducts(ctx)],
		["offers.html", await renderOffers(ctx)],
		["functions.html", await renderFunctions(ctx)],
		["follow-ups.html", await renderFollowUps(ctx)],
		["resale.html", await renderResaleDesk(ctx)],
		["resale-stock.html", await renderStock(ctx)],
		["resale-inquiries.html", await renderInquiries(ctx)],
		["resale-buying.html", await renderBuying(ctx)],
		["resale-sales.html", await renderSales(ctx)],
		["assistant.html", await renderAssistant(ctx)],
		["unanswered.html", await renderUnanswered(ctx)],
		["more.html", renderMore(ctx)],
		["settings.html", renderSettings(ctx)],
		[
			"desk.html",
			deskPage(
				{
					killed: false,
					sessions: [
						{
							id: "preview",
							label: "Owner desk",
							allow: ["screenshot", "click"],
							expires_at_ms: Date.parse("2030-01-08T15:00:00Z"),
							actions: 1,
							pending: [
								{
									id: "preview-approval",
									action_key: "click",
									summary: "click 120,80",
								},
							],
						},
					],
				},
				ctx.fmt,
			),
		],
		[
			NOT_FOUND,
			renderMessage(ctx, "Not found", "There is nothing at this address."),
		],
	];
	for (const { file, render } of OFFICE_LIST_PAGES)
		pages.push([file, await render(ctx)]);
	for (const { file, render } of records) pages.push([file, await render()]);
	for (const { ref, file } of urgent)
		pages.push([file, await renderUrgent(ctx, ref)]);
	for (const { id, file } of holds)
		pages.push([file, await renderHold(ctx, id)]);
	for (const [i, c] of callRows.entries())
		pages.push([`call-${i + 1}.html`, await renderCall(ctx, c.id)]);
	for (const [i, c] of contactRows.entries())
		pages.push([`contact-${i + 1}.html`, await renderContact(ctx, c.id)]);
	// Last: each writes the heartbeats of its state, in memory.
	for (const { name, write } of CLOCK_STATES) {
		await write(services, clock);
		pages.push([`functions-${name}.html`, await renderFunctions(ctx)]);
		pages.push([`follow-ups-${name}.html`, await renderFollowUps(ctx)]);
	}

	return pages.flatMap(([name, body]): [string, string][] =>
		body === undefined ? [] : [[name, rewriteLinks(body.value, files)]],
	);
}

/** Writes each page as a new file (0600; never through an existing file), then the marker. */
async function writePages(
	outDir: string,
	pages: readonly [string, string][],
): Promise<void> {
	const create = async (name: string, body: string) => {
		try {
			await writeFile(join(outDir, name), body, { mode: 0o600, flag: "wx" });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST")
				throw new Refused(
					"a page would replace a file the preview did not write",
				);
			throw error;
		}
	};
	for (const [name, body] of pages) await create(name, body);
	await create(
		MARKER_FILE,
		`${MARKER_HEAD}\n${pages.map(([name]) => name).join("\n")}\n`,
	);
}

interface PreviewContext {
	stdout(text: string): void;
	stderr(text: string): void;
}

const USAGE =
	"usage: pnpm ui:preview (step 2: tsx src/cli/ui_preview.ts [--snapshot <file>] [--out <dir>])\n";

/** Returns the process exit code. */
export async function runUiPreview(
	argv: string[],
	ctx: PreviewContext,
): Promise<number> {
	let snapshotPath: string;
	let outDir: string;
	try {
		const { values } = parseArgs({
			args: argv,
			options: { snapshot: { type: "string" }, out: { type: "string" } },
			strict: true,
			allowPositionals: false,
		});
		snapshotPath = resolve(values.snapshot ?? DEFAULT_SNAPSHOT);
		outDir = resolve(values.out ?? DEFAULT_OUT);
	} catch {
		ctx.stderr(USAGE);
		return 2;
	}
	let snapshot: Uint8Array<ArrayBuffer>;
	try {
		snapshot = new Uint8Array(await readFile(snapshotPath));
	} catch {
		ctx.stderr(
			"ui:preview: no data snapshot yet; run step 1 first (pnpm ui:preview runs both)\n",
		);
		return 1;
	}
	try {
		const handle = await openSnapshotDatabase(snapshot).catch(() => {
			throw new Refused("the --snapshot file is not a preview snapshot");
		});
		try {
			const marker = await handle.provenance().catch(() => null);
			if (marker !== PREVIEW_PROVENANCE)
				throw new Refused(
					"the snapshot was not written by the preview's data step (no provenance marker)",
				);
			const clock = new ManualClock(previewNow());
			const config = parseBusinessConfig({ locale: PREVIEW_LOCALE });
			const deps: ServiceDeps = {
				db: handle.db,
				clock,
				ids: new RandomIdGenerator(),
				config,
			};
			await seedPreviewRows(deps, clock, PREVIEW_LOCALE);
			await seedPreviewMessage(deps);
			await seedPreviewHold(deps);
			const pages = await renderPreviewPages(
				{
					db: handle.db,
					clock,
					ids: new SequentialIdGenerator(),
					config,
				},
				clock,
			);
			await prepareOutDir(
				outDir,
				pages.map(([name]) => name),
			);
			await writePages(outDir, pages);
			const shown = relative(process.cwd(), outDir) || ".";
			ctx.stdout(
				`ui:preview: wrote ${pages.length} pages to ${shown}/ (open ${shown}/index.html).\n` +
					"ui:preview: the snapshot carries the data step's provenance marker, and made-up office and shop records were added in memory: every record shown is seeded, simulated or made up; none is a real person's data.\n" +
					`ui:preview: rendered with the routes' own page functions; no server, no socket, no login. Times in ${PREVIEW_LOCALE.timezone} (a preview setting).\n`,
			);
			return 0;
		} finally {
			await handle.close();
		}
	} catch (error) {
		if (error instanceof Refused) {
			ctx.stderr(`ui:preview: refused: ${error.message}\n`);
			return 1;
		}
		throw error;
	}
}

async function main(): Promise<void> {
	process.exitCode = await runUiPreview(process.argv.slice(2), {
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
	});
}

const entry = process.argv[1];
if (entry !== undefined && resolve(entry) === fileURLToPath(import.meta.url))
	await runCli("ui:preview", main);
