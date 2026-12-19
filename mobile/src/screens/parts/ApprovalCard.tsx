import { useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import type { Approval, ApprovalAnswer } from "../../api/types";
import { approvalKindLabel, decide, holdsCard, OUTCOME_WORDS } from "../../lib/approve";
import type { BiometricResult } from "../../lib/biometric";
import { formatExpires, formatMoney } from "../../lib/format";
import { haptic } from "../../lib/haptics";
import { useLive } from "../../session/LiveContext";
import { useSession } from "../../session/SessionContext";
import { Button, ConfirmSheet, Pill, Txt } from "../../ui/components";
import { radius, space, useTheme } from "../../ui/theme";

/*
 * One approval as the owner sees it, on Approve and in Home's stream (D-170): what it is, the amount,
 * and exactly the words that will go out (the bytes whose digest the answer carries), then Decline and
 * Approve. Approving asks for Face ID when the computer says so; declining never does.
 */

export function ApprovalBody({ a, busy, onAnswer }: { a: Approval; busy: boolean; onAnswer: (answer: ApprovalAnswer) => void }) {
	const t = useTheme();
	const card = holdsCard(a);
	return (
		<View style={{ gap: space.m }}>
			<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
				<Pill label={approvalKindLabel(a.kind)} tone="primary" />
				{a.needs_face_id ? <Pill label="Face ID needed" tone="accent" /> : null}
				<Pill label={formatExpires(a.expires_at)} />
			</View>
			<Txt variant="title">{a.title}</Txt>
			<Txt muted>{a.summary}</Txt>
			{a.money ? (
				<View style={[styles.money, { backgroundColor: t.cardAlt }]}>
					<Txt variant="small" muted>
						Amount
					</Txt>
					<Txt variant="title" testID={`approval-money-${a.id}`}>
						{formatMoney(a.money)}
					</Txt>
				</View>
			) : null}
			<Txt variant="tiny" muted style={{ textTransform: "uppercase" }}>
				Exactly what will happen
			</Txt>
			<View style={[styles.payload, { backgroundColor: t.cardAlt }]}>
				<Txt
					selectable
					variant="small"
					style={{ fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }) }}
					testID={`approval-payload-${a.id}`}
				>
					{a.payload}
				</Txt>
			</View>
			{card ? (
				<View style={[styles.money, { backgroundColor: t.dangerSoft }]} testID={`approval-card-${a.id}`}>
					<Txt color={t.danger}>These words hold a card number, so the phone can't approve them. Approve on the computer, or decline here.</Txt>
				</View>
			) : null}
			<View style={{ flexDirection: "row", gap: space.s }}>
				<Button
					label="Decline"
					kind="secondary"
					icon="close"
					onPress={() => onAnswer("decline")}
					disabled={busy}
					style={{ flex: 1 }}
					accessibilityLabel={`Decline: ${a.title}`}
					testID={`decline-${a.id}`}
				/>
				<Button
					label="Approve"
					kind="primary"
					icon={a.needs_face_id ? "scan" : "checkmark"}
					onPress={() => {
						// A selection tick, not a "done" buzz: the outcome buzz waits for the computer's answer.
						haptic("select");
						onAnswer("approve");
					}}
					busy={busy}
					disabled={card}
					style={{ flex: 1.4 }}
					accessibilityLabel={`Approve: ${a.title}`}
					testID={`approve-${a.id}`}
				/>
			</View>
		</View>
	);
}

/**
 * In Home's stream (D-170) an approval starts compact: what it is, the amount and the first lines of
 * its words. Approve and Decline appear only once it is opened and every word is on screen, so the
 * digest still covers exactly what the owner saw.
 */
export function CompactApproval({ a, busy, onAnswer }: { a: Approval; busy: boolean; onAnswer: (answer: ApprovalAnswer) => void }) {
	const t = useTheme();
	const [open, setOpen] = useState(false);
	if (open) {
		return (
			<View style={{ gap: space.m }}>
				<ApprovalBody a={a} busy={busy} onAnswer={onAnswer} />
				<Button
					label="Hide"
					kind="ghost"
					onPress={() => setOpen(false)}
					accessibilityLabel={`Hide: ${a.title}`}
					testID={`hide-${a.id}`}
					style={{ minHeight: 40 }}
				/>
			</View>
		);
	}
	return (
		<View style={{ gap: space.s }}>
			<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
				<Pill label={approvalKindLabel(a.kind)} tone="primary" />
				{a.needs_face_id ? <Pill label="Face ID needed" tone="accent" /> : null}
			</View>
			<View style={{ flexDirection: "row", alignItems: "flex-start", gap: space.m }}>
				<View style={{ flex: 1, gap: 2 }}>
					<Txt variant="heading">{a.title}</Txt>
					<Txt variant="small" muted>
						{a.summary}
					</Txt>
				</View>
				{a.money ? (
					<Txt variant="heading" testID={`approval-money-${a.id}`}>
						{formatMoney(a.money)}
					</Txt>
				) : null}
			</View>
			<View style={[styles.preview, { backgroundColor: t.cardAlt }]}>
				<Txt
					variant="small"
					muted
					numberOfLines={3}
					style={{ fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }) }}
					testID={`approval-preview-${a.id}`}
				>
					{a.payload}
				</Txt>
			</View>
			<Button
				label="Review and answer"
				kind="secondary"
				icon="eye-outline"
				onPress={() => setOpen(true)}
				accessibilityLabel={`Review and answer: ${a.title}`}
				accessibilityHint="Shows every word that will go out, then Approve and Decline"
				testID={`review-${a.id}`}
				style={{ minHeight: 44 }}
			/>
		</View>
	);
}

export type DecisionNotice = { text: string; tone: "good" | "danger" | "plain" };

/**
 * Answers approvals: by the digest of what was shown, Face ID first when needed, then tells the
 * owner what happened in plain words. `onGone` takes an answered (or vanished) one off the list;
 * `onStale` reads the list again when the words may have changed.
 */
export function useApprovalDecider({
	confirm,
	onGone,
	onStale,
}: {
	confirm: (prompt: string) => Promise<BiometricResult>;
	onGone: (id: string) => void;
	onStale: () => void;
}) {
	const { api, me, mock } = useSession();
	const live = useLive();
	const [busy, setBusy] = useState<string | null>(null);
	const [notice, setNotice] = useState<DecisionNotice | null>(null);
	const [practice, setPractice] = useState<Approval | null>(null);

	const run = async (a: Approval, answer: ApprovalAnswer, confirmFn: (p: string) => Promise<BiometricResult> = confirm) => {
		setBusy(a.id);
		setNotice(null);
		try {
			const res = await decide(api, a, answer, confirmFn);
			if (!res.done) {
				if (res.why === "biometric" && res.unavailable && mock && Platform.OS === "web") {
					setPractice(a);
					return;
				}
				setNotice({ text: res.message, tone: "danger" });
				// Gone or answered elsewhere: take it off this list.
				if (res.why === "refused" && (res.refusal === "not_found" || res.refusal === "already_answered")) {
					onGone(a.id);
					void live.refreshApprovals();
				}
				return;
			}
			haptic(res.outcome === "approved" ? "success" : "warning");
			const sim = res.outcome === "approved" && me?.simulation ? " Simulation: nothing real was sent." : "";
			const nothingDone = res.outcome === "changed" || res.outcome === "refused";
			setNotice({
				text: `${OUTCOME_WORDS[res.outcome] ?? OUTCOME_WORDS.refused}${sim}`,
				tone: res.outcome === "approved" ? "good" : nothingDone ? "danger" : "plain",
			});
			onGone(a.id);
			// It changed or was refused: read the list again (the words, and so the hash, may be new).
			if (nothingDone) onStale();
			void live.refreshApprovals();
		} catch (e) {
			const message = e instanceof Error ? e.message : "Something went wrong.";
			setNotice({ text: `${message} Nothing was done.`, tone: "danger" });
		} finally {
			setBusy(null);
		}
	};

	/** The web preview has no Face ID: in mock mode a practice sheet stands in. */
	const practiceSheet = (
		<ConfirmSheet
			visible={practice !== null}
			title="Practice approval"
			detail="This web preview can't check Face ID. On a phone, Face ID or your passcode is asked here. Approve this practice item?"
			confirmLabel="Approve (practice)"
			onCancel={() => setPractice(null)}
			onConfirm={() => {
				const a = practice;
				setPractice(null);
				if (a) void run(a, "approve", async () => ({ ok: true }));
			}}
		/>
	);

	return { busy, notice, setNotice, run, practiceSheet };
}

const styles = StyleSheet.create({
	money: { borderRadius: radius.s, padding: space.m },
	payload: { borderRadius: radius.s, padding: space.m },
	preview: { borderRadius: radius.s, paddingHorizontal: space.m, paddingVertical: space.s },
});
