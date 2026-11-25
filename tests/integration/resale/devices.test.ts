import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { resaleDevices } from "../../../src/owner/resale_devices.js";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "resale-devices-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("photos go to nobody unless the switch and the key are both there", () => {
	const key = ["sk", "test", "only"].join("-");
	const env = { RESALE_DIR: join(dir, "desk") };
	const off = resaleDevices({ ...env, ANTHROPIC_API_KEY: key }, dir);
	expect(off.devices.describer).toBeUndefined();
	expect(off.state).toMatchObject({ state: "off" });
	const noKey = resaleDevices(
		{ ...env, OWNER_STOCK_DESCRIBER: "anthropic" },
		dir,
	);
	expect(noKey.devices.describer).toBeUndefined();
	expect(noKey.state.note).toContain("ANTHROPIC_API_KEY");
	const on = resaleDevices(
		{ ...env, OWNER_STOCK_DESCRIBER: "anthropic", ANTHROPIC_API_KEY: key },
		dir,
	);
	expect(on.devices.describer?.name).toBe("anthropic:claude-sonnet-5-5");
	expect(JSON.stringify(on)).not.toContain(key);
});
