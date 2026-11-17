/**
 * Listing src/ (D-030, BC-3, RB-5 to RB-7; review BR-9, BR-10, BR3-1): every file, symlinks
 * followed and reported, each folder checked against the layout table, each file against the
 * known source and data types. The only source extension under src/ is .ts (BR3-1): any other
 * is a layout violation, and the file is still read so the other rules report it too. What cannot be inspected (a folder that cannot be searched, a pipe, a
 * socket or a device) is a violation, never skipped.
 */
import { lstatSync, readdirSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { display, kindOf, realOf, toPosix } from "./project.js";
import type { Report } from "./report.js";
import type { Located } from "./resolve.js";
import {
	isAllowedData,
	LAYOUT,
	SOURCE_EXTENSION,
	TYPESCRIPT_MODULE,
} from "./rules.js";

export interface Listing {
	readonly files: Located[];
	readonly sourceCount: number;
}

export function listSrc(root: string, report: Report): Listing {
	const src = join(root, "src");
	const files: Located[] = [];
	const visited = new Set<string>([realOf(src)]);
	let sourceCount = 0;
	const walk = (dir: string): void => {
		let entries: string[];
		try {
			entries = readdirSync(dir).sort();
		} catch (error) {
			report.add(
				"unparseable",
				display(root, dir),
				`the folder cannot be listed (${String(error)})`,
			);
			return;
		}
		for (const name of entries) {
			const listed = join(dir, name);
			const rel = toPosix(relative(src, listed));
			const shown = `src/${rel}`;
			const segments = rel.split("/");
			if ((LAYOUT.ignoredNames as readonly string[]).includes(name)) continue;
			let link = false;
			try {
				link = lstatSync(listed).isSymbolicLink();
			} catch (error) {
				report.add(
					"uninspectable",
					shown,
					`it cannot be inspected (${codeOf(error)}): the folder above it may not be searchable`,
				);
				continue;
			}
			if (link)
				report.add(
					"src-layout",
					shown,
					"a symlink under src/ (the check follows it, but it hides where the code lives)",
				);
			if (
				(LAYOUT.forbiddenNames as readonly string[]).some(
					(f) => f.toLowerCase() === name.toLowerCase(),
				) ||
				LAYOUT.forbiddenPattern.test(name)
			)
				report.add(
					"src-layout",
					shown,
					`${name} under src/ changes how the code around it is resolved or compiled`,
				);
			const kind = kindOf(listed);
			if (kind === "dir") {
				checkFolder(segments, shown, report);
				const real = realOf(listed);
				if (visited.has(real)) continue;
				visited.add(real);
				walk(listed);
			} else if (kind === "file") {
				if (
					segments.length === 1 &&
					!(LAYOUT.topFiles as readonly string[]).includes(name)
				)
					report.add(
						"src-layout",
						shown,
						"a file directly under src/ that is not in the layout table",
					);
				if (SOURCE_EXTENSION.test(name)) {
					// BR3-1: still read, so the other rules report what the file does too.
					if (!TYPESCRIPT_MODULE.test(name))
						report.add(
							"src-layout",
							shown,
							`${extOf(name)} under src/: the project is TypeScript modules only, so the only source extension under src/ is .ts (declarations .d.ts included)`,
						);
					sourceCount++;
					files.push({ listed, real: realOf(listed) });
				} else if (isAllowedData(rel)) {
					files.push({ listed, real: realOf(listed) });
				} else {
					report.add(
						"src-file-type",
						shown,
						`${extname(name) || "a file without an extension"} is not a source type the check reads`,
					);
				}
			} else if (link && special(listed) === undefined) {
				report.add("unresolved", shown, "a symlink that points nowhere");
			} else {
				report.add(
					"uninspectable",
					shown,
					`it is ${special(listed) ?? "something that cannot be inspected"}, not a file or a folder`,
				);
			}
		}
	};
	if (kindOf(src) === "dir") walk(src);
	return { files, sourceCount };
}

/** The source extension as written (`.cjs`, `.d.mts`, `.TS`). */
const extOf = (name: string): string =>
	/(?:\.d)?\.[^.]+$/i.exec(name)?.[0] ?? extname(name);

const codeOf = (error: unknown): string =>
	(error as { code?: string }).code ?? String(error);

/** What a path that is neither a file nor a folder is, or undefined when it does not exist. */
function special(path: string): string | undefined {
	try {
		const s = statSync(path);
		if (s.isFIFO()) return "a named pipe (FIFO)";
		if (s.isSocket()) return "a socket";
		if (s.isCharacterDevice() || s.isBlockDevice()) return "a device";
		return "neither a file nor a folder";
	} catch (error) {
		return codeOf(error) === "ENOENT"
			? undefined
			: `not inspectable (${codeOf(error)})`;
	}
}

function checkFolder(
	segments: readonly string[],
	shown: string,
	report: Report,
): void {
	const name = segments[segments.length - 1] as string;
	let allowed: readonly string[] | undefined;
	if (segments.length === 1) allowed = LAYOUT.topFolders;
	else if (segments.length === 2)
		allowed = LAYOUT.subFolders[(segments[0] as string).toLowerCase()];
	if (allowed === undefined) return;
	if (allowed.includes(name)) return;
	const folded = allowed.find((a) => a.toLowerCase() === name.toLowerCase());
	report.add(
		"src-layout",
		shown,
		folded !== undefined
			? `the folder is spelled ${name}, the layout table says ${folded} (letter case matters on other disks)`
			: "a folder that is not in the layout table, so no rule and no public root covers it",
	);
}
