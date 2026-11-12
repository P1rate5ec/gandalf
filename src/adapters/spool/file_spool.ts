import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type {
	CorruptSpoolLine,
	LeadSpool,
	SpoolReadResult,
	SpoolRecord,
} from "./port.js";

const spoolRecordSchema = z.object({
	spool_id: z.uuid(),
	recorded_at: z.iso.datetime(),
	call: z.object({
		provider: z.string(),
		provider_call_id: z.string(),
		from_e164: z.string().nullable(),
		to_e164: z.string().nullable(),
	}),
	captured: z.object({
		name: z.string().optional(),
		phone: z.string().optional(),
		email: z.string().optional(),
		address: z.string().optional(),
		need_summary: z.string().optional(),
	}),
	turns: z.array(
		z.object({ role: z.enum(["caller", "assistant"]), text: z.string() }),
	),
	reason: z.string(),
});
const replayedSchema = z.array(z.uuid());

const SPOOL_FILE = "leads.jsonl";
const REPLAYED_FILE = "replayed.json";
const FILE_MODE = 0o600;

/**
 * Append-only JSONL spool in a directory chosen by the caller. One fsync'd append
 * per record; replayed ids live in a sidecar written atomically (temp then rename).
 * Writes from one process are serialized; each record is a single O_APPEND write.
 */
export class FileLeadSpool implements LeadSpool {
	private readonly spoolPath: string;
	private readonly replayedPath: string;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(private readonly directory: string) {
		this.spoolPath = join(directory, SPOOL_FILE);
		this.replayedPath = join(directory, REPLAYED_FILE);
	}

	append(record: SpoolRecord): Promise<void> {
		const line = `${JSON.stringify(spoolRecordSchema.parse(record))}\n`;
		return this.serialize(async () => {
			await mkdir(this.directory, { recursive: true, mode: 0o700 });
			const handle = await open(this.spoolPath, "a", FILE_MODE);
			try {
				await handle.appendFile(line, "utf8");
				await handle.sync();
			} finally {
				await handle.close();
			}
		});
	}

	async readPending(): Promise<SpoolReadResult> {
		const replayed = new Set(await this.readReplayed());
		const text = await readIfExists(this.spoolPath);
		const records: SpoolRecord[] = [];
		const corrupt_lines: CorruptSpoolLine[] = [];
		const seen = new Set<string>();
		if (text === undefined) return { records, corrupt_lines };
		const lines = text.split("\n");
		lines.forEach((line, index) => {
			if (line === "") return;
			const line_number = index + 1;
			let parsed: unknown;
			try {
				parsed = JSON.parse(line);
			} catch {
				corrupt_lines.push({ line_number, reason: "not valid JSON" });
				return;
			}
			const result = spoolRecordSchema.safeParse(parsed);
			if (!result.success) {
				const fields = result.error.issues.map(
					(i) => i.path.join(".") || "(record)",
				);
				corrupt_lines.push({
					line_number,
					reason: `does not match the spool record schema: ${[...new Set(fields)].join(", ")}`,
				});
				return;
			}
			const record = result.data as SpoolRecord;
			if (replayed.has(record.spool_id) || seen.has(record.spool_id)) return;
			seen.add(record.spool_id);
			records.push(record);
		});
		return { records, corrupt_lines };
	}

	markReplayed(spool_ids: string[]): Promise<void> {
		return this.serialize(async () => {
			const merged = [
				...new Set([...(await this.readReplayed()), ...spool_ids]),
			];
			await mkdir(this.directory, { recursive: true, mode: 0o700 });
			const temp = `${this.replayedPath}.${process.pid}.tmp`;
			const handle = await open(temp, "w", FILE_MODE);
			try {
				await handle.writeFile(JSON.stringify(merged), "utf8");
				await handle.sync();
			} finally {
				await handle.close();
			}
			try {
				await rename(temp, this.replayedPath);
			} catch (error) {
				await unlink(temp).catch(() => undefined);
				throw error;
			}
		});
	}

	private async readReplayed(): Promise<string[]> {
		const text = await readIfExists(this.replayedPath);
		if (text === undefined) return [];
		try {
			return replayedSchema.parse(JSON.parse(text));
		} catch (cause) {
			// Treating a damaged sidecar as empty would replay every lead twice.
			throw new Error(
				`spool replayed-ids file is unreadable (${REPLAYED_FILE})`,
				{ cause },
			);
		}
	}

	private serialize<T>(task: () => Promise<T>): Promise<T> {
		const run = this.queue.then(task, task);
		this.queue = run.catch(() => undefined);
		return run;
	}
}

async function readIfExists(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}
