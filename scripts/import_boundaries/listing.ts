/**
 * Listing src/ (D-030, BC-3, RB-5 to RB-7): every file, symlinks followed and reported, each
 * folder checked against the layout table, each file against the known source and data types.
 */
import { lstatSync, readdirSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { display, kindOf, realOf, toPosix } from "./project.js";
import type { Report } from "./report.js";
import type { Located } from "./resolve.js";
import { isAllowedData, LAYOUT, SOURCE_EXTENSION } from "./rules.js";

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
			} catch {
				// vanished while listing: kindOf below reports nothing for it
			}
			if (link)
				report.add(
					"src-layout",
					shown,
					"a symlink under src/ (the check follows it, but it hides where the code lives)",
				);
			if (
				(LAYOUT.forbiddenNames as readonly string[]).includes(name) ||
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
			} else if (link) {
				report.add("unresolved", shown, "a symlink that points nowhere");
			}
		}
	};
	if (kindOf(src) === "dir") walk(src);
	return { files, sourceCount };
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
