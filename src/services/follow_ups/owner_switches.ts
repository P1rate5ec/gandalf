import { eq } from "drizzle-orm";
import { followUpSettings, followUpSwitches } from "../../db/schema.js";
import {
	AUTOMATION_FUNCTIONS,
	EXTRA_ITEMS,
} from "../../domain/automations/index.js";
import {
	isSettingKey,
	parseSetting,
} from "../../domain/automations/run/settings.js";
import { inTransaction, type ServiceDeps } from "../deps.js";
import {
	auditOwner,
	done,
	OWNER,
	type OwnerResult,
	refuse,
} from "./owner_common.js";

/** The owner's switches and settings. Every function ships off: no row is off. */

export async function setSwitch(
	deps: ServiceDeps,
	input: { function_number: number; enabled: boolean },
): Promise<OwnerResult<{ switch_key: string; enabled: boolean }>> {
	const fn = AUTOMATION_FUNCTIONS.find(
		(f) => f.number === input.function_number,
	);
	if (fn === undefined)
		return refuse("not_found", "There is no function with that number.");
	return setSwitchKey(deps, fn.switch.key, input.enabled === true);
}

/** The switch of an item outside the 30 (invoice reminders). Off until the owner turns it on. */
export async function setExtraSwitch(
	deps: ServiceDeps,
	input: { item_id: string; enabled: boolean },
): Promise<OwnerResult<{ switch_key: string; enabled: boolean }>> {
	const item = EXTRA_ITEMS.find((i) => i.id === input.item_id);
	return item === undefined
		? refuse("not_found", "There is no such item.")
		: setSwitchKey(deps, item.switch.key, input.enabled === true);
}

async function setSwitchKey(
	deps: ServiceDeps,
	key: string,
	enabled: boolean,
): Promise<OwnerResult<{ switch_key: string; enabled: boolean }>> {
	const now = deps.clock.now();
	await inTransaction(deps, async (tx) => {
		await tx
			.insert(followUpSwitches)
			.values({ switchKey: key, enabled, changedBy: OWNER, changedAt: now })
			.onConflictDoUpdate({
				target: followUpSwitches.switchKey,
				set: { enabled, changedBy: OWNER, changedAt: now },
			});
		await auditOwner(tx, deps, "follow_up_switch_set", "switch", key, {
			enabled,
		});
	});
	return done({ switch_key: key, enabled });
}

/** `value: null` unsets the setting. A value that does not parse is refused. */
export async function setSetting(
	deps: ServiceDeps,
	input: { key: string; value: unknown },
): Promise<OwnerResult<{ key: string }>> {
	const { key } = input;
	if (!isSettingKey(key))
		return refuse("not_found", "There is no follow-up setting of that name.");
	const value =
		input.value === null ? undefined : parseSetting(key, input.value);
	if (input.value !== null && value === undefined)
		return refuse("invalid_input", `That is not a valid value for ${key}.`);
	const now = deps.clock.now();
	await inTransaction(deps, async (tx) => {
		/* No DELETE is granted to the app: an unset setting is one that cannot parse. */
		const stored = value ?? { unset: true };
		const [before] = await tx
			.select({ key: followUpSettings.key })
			.from(followUpSettings)
			.where(eq(followUpSettings.key, key));
		if (before !== undefined || value !== undefined)
			await tx
				.insert(followUpSettings)
				.values({ key, value: stored, changedBy: OWNER, changedAt: now })
				.onConflictDoUpdate({
					target: followUpSettings.key,
					set: { value: stored, changedBy: OWNER, changedAt: now },
				});
		await auditOwner(tx, deps, "follow_up_setting_set", "setting", key, {
			set: value !== undefined,
		});
	});
	return done({ key });
}
