import {
	type CarrierEnv,
	carrierServerProblems,
	deliveryProblems,
} from "../../config/carrier_env.js";
import { EnvError, loadEnv } from "../../config/env.js";
import { type CheckId, type CheckResult, result } from "./report.js";

/*
 * `pnpm preflight`, the phone company's and the delivery worker's settings, by NAME. Off is the
 * default and is said as such; on and incomplete is a failure, because the process would refuse
 * to start. No value is reported: not a number, not an address, not a key.
 */

const RUNBOOK = "docs/runbooks/carrier.md";
const VARIABLE = /[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+/g;
const namesIn = (lines: readonly string[]): string[] =>
	[...new Set(lines.flatMap((line) => line.match(VARIABLE) ?? []))].sort();

const on = (env: CarrierEnv, names: readonly (keyof CarrierEnv)[]): string[] =>
	names.filter((name) => env[name] === true);

function line(
	id: CheckId,
	status: "pass" | "warn" | "fail",
	code: string,
	message: string,
	variables: readonly string[] = [],
): CheckResult {
	return result(id, status, code, message, {
		runbook: RUNBOOK,
		...(variables.length === 0 ? {} : { details: { variables } }),
	});
}

function carrier(env: CarrierEnv): CheckResult {
	const switches = on(env, ["CARRIER_VOICE", "CARRIER_TEXTS"]);
	if (switches.length === 0)
		return line(
			"env.carrier",
			"pass",
			"carrier_off",
			"The phone line is off: no call and no text is answered by this system.",
		);
	const problems = carrierServerProblems(env);
	return problems.length > 0
		? line(
				"env.carrier",
				"fail",
				"carrier_settings_incomplete",
				"The carrier server would refuse to start: a setting it needs is missing or wrong.",
				namesIn(problems),
			)
		: line(
				"env.carrier",
				"pass",
				"carrier_settings_complete",
				"Every setting the carrier server needs is set. That the phone company accepts them is not checked here.",
				switches,
			);
}

function delivery(env: CarrierEnv): CheckResult {
	const switches = on(env, [
		"DELIVERY_OUTBOUND_MESSAGES",
		"DELIVERY_FOLLOW_UPS",
		"DELIVERY_OWNER_ALERTS",
		"DELIVERY_CALL_NOTES",
		"CARRIER_TEXT_REPLIES",
	]);
	if (switches.length === 0)
		return line(
			"env.delivery",
			"pass",
			"delivery_off",
			"Nothing is sent: every sending switch is off.",
		);
	const problems = deliveryProblems(env);
	if (problems.length > 0)
		return line(
			"env.delivery",
			"fail",
			"delivery_settings_incomplete",
			"The delivery worker would refuse to send: a setting it needs is missing or wrong.",
			namesIn(problems),
		);
	switch (env.DELIVERY_ALLOW_LIST.kind) {
		case "nobody":
			return line(
				"env.delivery",
				"warn",
				"delivery_nobody_allowed",
				"Sending is on and nobody is on the allow-list: nothing is sent.",
				["DELIVERY_ALLOW_LIST", ...switches],
			);
		case "everyone":
			return line(
				"env.delivery",
				"warn",
				"delivery_everyone_allowed",
				"Sending is on and not limited to a list: anyone the other rules allow is sent messages.",
				["DELIVERY_ALLOW_LIST", ...switches],
			);
		default:
			return line(
				"env.delivery",
				"pass",
				"delivery_limited_to_a_list",
				"Sending is on and limited to the addresses on the allow-list.",
				switches,
			);
	}
}

/** Both lines; a setting that does not parse fails both, by the names of the bad ones. */
export function carrierChecks(
	source: Readonly<Record<string, string | undefined>>,
): CheckResult[] {
	let env: CarrierEnv;
	try {
		// Only these settings: a bad variable elsewhere has its own line.
		env = loadEnv(
			Object.fromEntries(
				Object.entries(source).filter(([name]) =>
					/^(?:CARRIER|TWILIO|RESEND|DELIVERY|OWNER_ALERT)_/.test(name),
				),
			),
		);
	} catch (error) {
		if (!(error instanceof EnvError)) throw error;
		const variables = namesIn(error.problems);
		return (["env.carrier", "env.delivery"] as const).map((id) =>
			line(
				id,
				"fail",
				"carrier_settings_invalid",
				"A carrier or delivery setting has an invalid value.",
				variables,
			),
		);
	}
	return [carrier(env), delivery(env)];
}
