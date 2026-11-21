/**
 * How a transport recognises the brain's call-limit path (O-6, D-030) from outside.
 *
 * A call that is over one of the brain's daily call limits is still answered, but by code
 * alone: no model request is made, the greeting ends without its open question, and the
 * callback-capture flow begins with one fixed sentence. Nothing else on the wire says so (no
 * status, no field, no action), so that sentence is the only signal a transport has. It is
 * copied here because the harness imports nothing of the brain;
 * tests/integration/voice_loop/voice_loop_limits_cli.test.ts holds the copy to the brain's own
 * line and to real capped calls. The brain speaks the same sentence when it could not check its
 * limits at all; the two cannot be told apart from outside.
 *
 * A capped call is not a conversation the scripts can judge: played on, it would be reported as
 * read-backs that never recovered and hang-ups that were not mid-turn, which names the brain's
 * conversation as the fault. The robot stops at the greeting and the report names the cause.
 */
export const CALL_LIMIT_INTRO =
	"I can take a message so the team can call you back.";

/** Whether a greeting's sentences hold the call-limit sentence, whole and alone. */
export function isCallLimitGreeting(says: readonly string[]): boolean {
	return says.includes(CALL_LIMIT_INTRO);
}
