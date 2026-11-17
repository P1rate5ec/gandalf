// Test support for w2_13r_rewrite_lock.test.ts (not a test file): a SECOND PROCESS that rewrites
// the spool file and stalls inside its rewrite, as a loaded or suspended machine would.
//
// Usage: node --import tsx w2_13r_stalled_rewriter.ts <spool dir> <spool id to mark replayed>
// It reads the spool, marks the id replayed and compacts, through the real file adapter. Its
// first rename that replaces or moves leads.jsonl (the rewrite's commit point, reached after
// every check the rewrite makes) is held: the process prints "STALLED" and waits for one line on
// stdin before it lets the rename run. It then prints "DONE <compaction result>" and exits 0.
// The node:fs/promises builtin is patched before the adapter is loaded (syncBuiltinESMExports
// updates the named exports every importer sees).
import { createRequire, syncBuiltinESMExports } from "node:module";

const require = createRequire(import.meta.url);
const fsp = require("node:fs/promises") as typeof import("node:fs/promises");
const realRename = fsp.rename;
let held = false;
const touchesSpool = (path: unknown): boolean =>
	String(path).endsWith("leads.jsonl");
fsp.rename = (async (from: unknown, to: unknown) => {
	if (!held && (touchesSpool(to) || touchesSpool(from))) {
		held = true;
		process.stdout.write("STALLED\n");
		await new Promise<void>((resolve) => {
			process.stdin.once("data", () => resolve());
		});
	}
	return realRename(from as string, to as string);
}) as typeof fsp.rename;
syncBuiltinESMExports();

const [dir, id] = process.argv.slice(2);
if (dir === undefined || id === undefined)
	throw new Error("usage: <spool dir> <spool id>");
const { FileLeadSpool } = await import(
	"../../../../src/adapters/spool/file_spool.js"
);
const spool = new FileLeadSpool(dir);
await spool.readPending();
await spool.markReplayed([id]);
const result = await spool.compact();
process.stdout.write(`DONE ${JSON.stringify(result)}\n`);
process.stdin.pause();
