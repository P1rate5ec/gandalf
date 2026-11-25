import { readDeliveries } from "../../services/delivery/shown.js";
import { readRunning } from "../../services/heartbeats.js";
import { listApprovals } from "../../services/office/approvals.js";
import type { MessagePort } from "../../services/office/approvals_types.js";
import { type Answered, latelyAnswered } from "../../services/office/lately.js";
import { readCarried } from "../../services/office/release.js";
import { isAboutVisit } from "../../services/visit_messages.js";
import type { SafeHtml } from "./html.js";
import type { PageContext } from "./pages.js";
import {
	approvalsPage,
	changePage,
	type Lately,
	type Notice,
} from "./view_approvals.js";

/** Which data feeds the approvals page and the form of one message's words. Reads only. */

export interface ApprovalsContext extends PageContext {
	/** The owner's own service (src/cli/message_port.ts). */
	readonly messages: MessagePort | undefined;
	/** Told of a source that could not be read: its name and the kind of failure, never words. */
	readonly failed?: (source: string, kind: string) => void;
}

async function readLately(ctx: PageContext): Promise<Lately> {
	let rows: readonly Answered[];
	try {
		rows = await latelyAnswered(ctx.services);
	} catch {
		return { rows: "unreadable", deliveries: "unreadable" };
	}
	return {
		rows,
		deliveries: await readDeliveries(
			ctx.services,
			rows.flatMap((row) => (row.key === null ? [] : [row.key])),
		),
	};
}

export async function renderApprovals(
	ctx: ApprovalsContext,
	notice?: Notice,
): Promise<SafeHtml> {
	const { services, messages, failed } = ctx;
	return approvalsPage(
		{
			list: await listApprovals(services, {
				messages,
				...(failed === undefined ? {} : { failed }),
			}),
			running: await readRunning(services, services.clock.now()),
			lately: await readLately(ctx),
			notice,
		},
		ctx.fmt,
	);
}

/** undefined: no such message waits, or it carries a document (the route answers 404). */
export async function renderChange(
	ctx: ApprovalsContext,
	id: string,
): Promise<SafeHtml | undefined> {
	const { services, messages } = ctx;
	const message = (await messages?.list())?.find((one) => one.id === id);
	if (message === undefined) return undefined;
	if ((await readCarried(services, [id])).has(id)) return undefined;
	return changePage(
		message,
		isAboutVisit(message.template),
		await readRunning(services, services.clock.now()),
		ctx.fmt,
	);
}
