import { useCallback, useState } from "react";
import { Platform } from "react-native";
import { useSession } from "../session/SessionContext";
import { ConfirmSheet } from "../ui/components";
import { type BiometricResult, confirmWithBiometrics } from "./biometric";
import { refusalWords } from "./refusals";

export type Confirm = (prompt: string) => Promise<BiometricResult>;

/**
 * Face ID / fingerprint / passcode before a consequential act (money, a document or message to a
 * customer, an urgent task). Fails closed. Only in the practice web preview, which has no Face ID,
 * a practice sheet stands in for it.
 */
export function useFaceId(confirm: Confirm = confirmWithBiometrics) {
	const { mock } = useSession();
	const [practice, setPractice] = useState<{ prompt: string; resolve: (r: BiometricResult) => void } | null>(null);

	const check = useCallback(
		async (prompt: string): Promise<BiometricResult> => {
			const b = await confirm(prompt);
			if (b.ok || b.reason !== "unavailable" || !mock || Platform.OS !== "web") return b;
			return new Promise<BiometricResult>((resolve) => setPractice({ prompt, resolve }));
		},
		[confirm, mock],
	);

	const close = (r: BiometricResult) => {
		practice?.resolve(r);
		setPractice(null);
	};

	const sheet = (
		<ConfirmSheet
			visible={practice !== null}
			title="Practice check"
			detail={`This web preview can't check Face ID. On a phone, Face ID or your passcode is asked here: "${practice?.prompt ?? ""}".`}
			confirmLabel="Go ahead (practice)"
			onCancel={() => close({ ok: false, reason: "cancelled", message: "Not done." })}
			onConfirm={() => close({ ok: true })}
		/>
	);
	return { check, sheet };
}

/** iOS can't show a sheet while another is still sliding away: wait for it. */
export function afterSheet(fn: () => void) {
	setTimeout(fn, Platform.OS === "ios" ? 450 : 0);
}

export type Act = {
	/** Sheet title, e.g. "Record this payment?" */
	title: string;
	/** Exactly what the phone shows and the computer will be told it saw. */
	detail: string;
	confirmLabel: string;
	/** Face ID before sending: money moves, a document or message goes to a customer. */
	faceId: boolean;
	danger?: boolean;
	/** Does it; returns the plain words for the result. */
	run: () => Promise<string>;
};

/**
 * One consequential act: a sheet that shows what will happen, then Face ID when asked, then the
 * call. A refusal from the computer is shown in plain words and means nothing was done.
 */
export function useAct(opts: { confirm?: Confirm; onDone?: (ok: boolean) => void } = {}) {
	const face = useFaceId(opts.confirm);
	const [pending, setPending] = useState<Act | null>(null);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);

	const go = async (a: Act) => {
		setPending(null);
		setNotice(null);
		if (a.faceId) {
			const b = await face.check(a.title.replace(/\?$/, ""));
			if (!b.ok) {
				setNotice({ text: b.message, tone: "danger" });
				return;
			}
		}
		setBusy(true);
		try {
			const words = await a.run();
			setNotice({ text: words, tone: "good" });
			opts.onDone?.(true);
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
			opts.onDone?.(false);
		} finally {
			setBusy(false);
		}
	};

	const sheets = (
		<>
			<ConfirmSheet
				visible={pending !== null}
				title={pending?.title ?? ""}
				detail={pending?.detail ?? ""}
				confirmLabel={pending?.confirmLabel ?? "Go ahead"}
				danger={pending?.danger}
				onCancel={() => setPending(null)}
				onConfirm={() => {
					if (pending) void go(pending);
				}}
			/>
			{face.sheet}
		</>
	);
	return { ask: setPending, busy, notice, setNotice, sheets };
}
