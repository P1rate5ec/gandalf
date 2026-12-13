import type {
	Change,
	Evidence,
	Learned,
	Overrides,
	StyleParts,
} from "../domain/style/index.js";

/*
 * The owner's writing style as the inspection pages reach it (D-155): through a port, as the
 * waiting messages are (office/approvals_types.ts), so that nothing in src/http/admin imports the
 * owner's side. src/cli/style_port.ts makes the one implementation; src/cli/admin_server.ts hands
 * it in.
 */

export interface StyleSeen {
	readonly enabled: boolean;
	readonly ready: boolean;
	readonly learned: Learned;
	readonly overrides: Overrides;
	readonly effective: StyleParts;
	readonly evidence: Evidence;
	readonly updated_at: Date | null;
}

export interface StyleTried {
	readonly enabled: boolean;
	readonly before: string;
	readonly after: string;
	readonly changes: readonly Change[];
	readonly avoided: readonly string[];
}

export type StyleRefused = { readonly refused: string };

export interface StylePort {
	read(): Promise<StyleSeen>;
	save(overrides: unknown): Promise<StyleSeen | StyleRefused>;
	switch(on: boolean): Promise<StyleSeen>;
	reset(): Promise<StyleSeen>;
	sample(text: string): Promise<StyleSeen | StyleRefused>;
	preview(text: string, channel: "sms" | "email"): Promise<StyleTried>;
}
