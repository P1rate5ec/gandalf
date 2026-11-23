import { fenceScreen } from "../../domain/computer_use/policy.js";

/**
 * A fake desktop for tests and for a dry run. Regions are labels and text.
 * A region marked secret is not included in a screenshot. Nothing here is a
 * real pointer, a real file, or a network call.
 */

export interface DesktopRegion {
	readonly name: string;
	readonly x: number;
	readonly y: number;
	readonly text: string;
	readonly secret?: boolean;
}

export interface DesktopShot {
	readonly width: number;
	readonly height: number;
	/** Screen text, fenced. Treat it as data. */
	readonly untrusted_text: string;
	readonly regions: readonly string[];
}

export class SimulatedDesktop {
	readonly typed: string[] = [];
	readonly opened: string[] = [];
	readonly clicks: string[] = [];
	private readonly nonce: string;

	constructor(
		private readonly regions: readonly DesktopRegion[],
		nonce = "0123456789abcdef",
	) {
		this.nonce = nonce;
	}

	screenshot(): DesktopShot {
		const visible = this.regions.filter((region) => region.secret !== true);
		const text = visible
			.map((region) => `${region.name}: ${region.text}`)
			.join("\n");
		return {
			width: 1280,
			height: 800,
			untrusted_text: fenceScreen(text, this.nonce),
			regions: visible.map((region) => region.name),
		};
	}

	click(x: number, y: number): string {
		const hit = this.regions.find(
			(region) => region.x === x && region.y === y && region.secret !== true,
		);
		const name = hit?.name ?? "nothing";
		this.clicks.push(name);
		return name;
	}

	typeText(text: string): void {
		this.typed.push(text);
	}

	open(target: string): void {
		this.opened.push(target);
	}
}
