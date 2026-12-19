import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import type { DocChannel, Estimate, EstimateStep, SeenEstimate } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import type { BiometricResult } from "../lib/biometric";
import { formatDay, formatMoney, plainWord, redactCards } from "../lib/format";
import { afterSheet, useAct } from "../lib/guard";
import { refusalWords } from "../lib/refusals";
import { useLive } from "../session/LiveContext";
import { useSession } from "../session/SessionContext";
import { Button, Card, Chips, Field, Loaded, Notice, Pill, Screen, ScreenHeader, SectionTitle, Sheet, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";
import { statusTone } from "./LeadsScreen";
import { Lines } from "./parts/Lines";

export const DOC_CHANNELS: { value: DocChannel; label: string }[] = [
	{ value: "sms", label: "Text" },
	{ value: "email", label: "Email" },
	{ value: "paper", label: "On paper" },
	{ value: "in_person", label: "In person" },
];

/** Paper and in person are the owner's own hand-over; text and email wait in Approve. */
export const byOwner = (c: DocChannel) => c === "paper" || c === "in_person";

/** States a new version can be made from: draft changes in place, the others go back to draft. */
const CHANGEABLE = ["draft", "approved", "awaiting_release", "sent"];

const seenOf = (e: Estimate): SeenEstimate => ({ version: e.version, total_minor: e.total.minor, number: e.number });

const STEP_WORDS: Record<EstimateStep, { label: string; title: string; done: string }> = {
	approved: { label: "Approve this estimate", title: "Approve this estimate?", done: "Approved. It can be sent now." },
	accepted: { label: "Customer accepted", title: "Mark it accepted by the customer?", done: "Marked accepted." },
	declined: { label: "Customer declined", title: "Mark it declined by the customer?", done: "Marked declined." },
	expired: { label: "Mark expired", title: "Mark this estimate expired?", done: "Marked expired." },
};

export default function EstimateScreen({ confirm }: { confirm?: (p: string) => Promise<BiometricResult> }) {
	const { id } = useLocalSearchParams<{ id: string }>();
	const estimateId = String(id ?? "");
	const router = useRouter();
	const t = useTheme();
	const tz = useBusinessTz();
	const { api, me } = useSession();
	const live = useLive();
	const r = useResource((x) => x.estimate(estimateId), estimateId);
	const act = useAct({ confirm, onDone: () => void r.refresh() });
	const [sending, setSending] = useState(false);
	const [channel, setChannel] = useState<DocChannel>("sms");
	const [naming, setNaming] = useState(false);
	const [templateName, setTemplateName] = useState("");
	const [winning, setWinning] = useState(false);
	const e = r.data;

	// FL-273: the owner's one tap after an acceptance; nothing marks the lead won by itself.
	const markWon = async (x: Estimate) => {
		setWinning(true);
		act.setNotice(null);
		try {
			await api.markLeadWon(x.id);
			act.setNotice({ text: "The lead is marked won.", tone: "good" });
		} catch (err) {
			act.setNotice({ text: refusalWords(err), tone: "danger" });
		} finally {
			setWinning(false);
			void r.refresh();
		}
	};

	const facts = (x: Estimate) => `Estimate ${x.number}, version ${x.version}\n${x.contact ?? "No customer named"}\nTotal ${formatMoney(x.total)}`;

	const step = (x: Estimate, to: EstimateStep) =>
		act.ask({
			title: STEP_WORDS[to].title,
			detail: facts(x),
			confirmLabel: STEP_WORDS[to].label,
			faceId: true,
			danger: to === "declined" || to === "expired",
			run: async () => {
				await api.stepEstimate(x.id, seenOf(x), to);
				return STEP_WORDS[to].done;
			},
		});

	const send = (x: Estimate) => {
		setSending(false);
		afterSheet(() => askSend(x));
	};
	const askSend = (x: Estimate) => {
		const how = DOC_CHANNELS.find((c) => c.value === channel)?.label.toLowerCase() ?? channel;
		act.ask({
			title: "Send this estimate?",
			detail: `${facts(x)}\nBy ${how}${byOwner(channel) ? " (you hand it over yourself)" : ". The message waits in Approve; nothing goes out until you approve it."}`,
			confirmLabel: "Send estimate",
			faceId: true,
			run: async () => {
				const res = await api.sendEstimate(x.id, seenOf(x), channel, byOwner(channel));
				void live.refreshApprovals();
				return res.message_id
					? "The estimate's message is waiting in Approve. Nothing went out yet."
					: me?.simulation
						? "Recorded as given. Simulation: nothing real was sent."
						: "Recorded as given.";
			},
		});
	};

	return (
		<Screen>
			<ScreenHeader title={e ? `Estimate ${e.number}` : "Estimate"} back subtitle={e ? `${e.title} · version ${e.version}` : undefined} />
			{act.notice ? <Notice text={act.notice.text} tone={act.notice.tone} testID="estimate-notice" /> : null}
			<Loaded r={r}>
				{(e) => (
					<ScrollView
						contentContainerStyle={{ paddingBottom: space.xxl }}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
					>
						<View style={{ paddingHorizontal: space.l, gap: space.s }}>
							<Card>
								<View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
									<Pill label={plainWord(e.state)} tone={statusTone(e.state)} />
									<Txt variant="title" testID="estimate-total">
										{formatMoney(e.total)}
									</Txt>
								</View>
								<Txt>{e.contact ?? "No customer named"}</Txt>
								<Txt muted>{e.valid_until ? `Good until ${formatDay(e.valid_until, tz)}` : "No end date"}</Txt>
							</Card>
							{e.suggestion?.kind === "mark_lead_won" ? (
								<View testID="estimate-suggestion">
									<Card>
										<Txt variant="heading">{e.suggestion.title}</Txt>
										<Txt muted>{e.suggestion.detail}</Txt>
										<Button label="Mark lead won" kind="good" icon="trophy-outline" onPress={() => void markWon(e)} busy={winning} testID="estimate-lead-won" />
									</Card>
								</View>
							) : null}
							{e.state === "draft" ? (
								<>
									<Button label="Approve this estimate" kind="good" icon="scan" onPress={() => step(e, "approved")} busy={act.busy} testID="estimate-approve" />
									<Button label="Mark expired" kind="secondary" onPress={() => step(e, "expired")} />
								</>
							) : null}
							{e.state === "approved" || e.state === "awaiting_release" ? (
								<>
									<Button label="Send to customer" icon="paper-plane-outline" onPress={() => setSending(true)} busy={act.busy} testID="estimate-send" />
									<Button label="Mark expired" kind="secondary" onPress={() => step(e, "expired")} />
								</>
							) : null}
							{e.state === "sent" ? (
								<View style={{ gap: space.s }}>
									<View style={{ flexDirection: "row", gap: space.s }}>
										<Button label="Accepted" kind="good" icon="checkmark" onPress={() => step(e, "accepted")} style={{ flex: 1 }} testID="estimate-accepted" />
										<Button label="Declined" kind="secondary" icon="close" onPress={() => step(e, "declined")} style={{ flex: 1 }} />
									</View>
									<Button label="Mark expired" kind="ghost" onPress={() => step(e, "expired")} />
								</View>
							) : null}
							{CHANGEABLE.includes(e.state) ? (
								<Button
									label="Change it"
									kind="secondary"
									icon="create-outline"
									onPress={() => router.push(`/quotes/new?estimate=${encodeURIComponent(e.id)}` as never)}
									testID="estimate-change"
								/>
							) : null}
							<View style={{ flexDirection: "row", gap: space.s }}>
								<Button
									label="Customer's view"
									kind="ghost"
									icon="eye-outline"
									onPress={() => router.push(`/quotes/preview/${encodeURIComponent(e.id)}` as never)}
									style={{ flex: 1 }}
									testID="estimate-preview"
								/>
								<Button
									label="Save as template"
									kind="ghost"
									icon="copy-outline"
									onPress={() => {
										setTemplateName(e.title.slice(0, 80));
										setNaming(true);
									}}
									style={{ flex: 1 }}
									testID="estimate-template"
								/>
							</View>
							{e.state === "awaiting_release" ? (
								<Button label="Its message is in Approve" kind="ghost" icon="checkmark-circle-outline" onPress={() => router.push("/approve" as never)} />
							) : null}
						</View>
						<SectionTitle>Lines</SectionTitle>
						<View style={{ paddingHorizontal: space.l }}>
							<Lines lines={e.lines} subtotal={e.subtotal} taxStatus={e.tax_status} tax={e.tax} total={e.total} />
						</View>
						{e.notes ? (
							<>
								<SectionTitle>Notes</SectionTitle>
								<View style={{ paddingHorizontal: space.l }}>
									<Card>
										<Txt>{redactCards(e.notes)}</Txt>
									</Card>
								</View>
							</>
						) : null}
						{e.terms ? (
							<>
								<SectionTitle>Terms</SectionTitle>
								<View style={{ paddingHorizontal: space.l }}>
									<Card>
										<Txt>{redactCards(e.terms)}</Txt>
									</Card>
								</View>
							</>
						) : null}
						{e.job_id ? (
							<View style={{ padding: space.l }}>
								<Button
									label="Open the job"
									kind="secondary"
									icon="hammer-outline"
									onPress={() => router.push(`/jobs/${encodeURIComponent(e.job_id!)}` as never)}
								/>
							</View>
						) : null}
					</ScrollView>
				)}
			</Loaded>
			<Sheet
				visible={sending}
				title="How does it go to the customer?"
				detail="Text and email wait in Approve for the exact words. Paper and in person are you handing it over."
				onClose={() => setSending(false)}
			>
				<Chips value={channel} onChange={setChannel} options={DOC_CHANNELS} testID="estimate-channel" />
				<Button label="Next" icon="arrow-forward" onPress={() => e && send(e)} testID="estimate-send-next" />
				<Button label="Cancel" kind="secondary" onPress={() => setSending(false)} />
			</Sheet>
			<Sheet
				visible={naming}
				title="Save as a template"
				detail="The title, terms and lines are kept; the customer and the notes are not. Price book lines take the price book's price when used."
				onClose={() => setNaming(false)}
			>
				<Field label="Template name" value={templateName} onChangeText={setTemplateName} maxLength={80} testID="estimate-template-name" />
				<Button
					label="Save template"
					icon="checkmark"
					disabled={templateName.trim().length === 0}
					onPress={() => {
						setNaming(false);
						const name = templateName.trim();
						afterSheet(() =>
							act.ask({
								title: "Save this template?",
								detail: `"${name}" from estimate ${e?.number ?? ""}`,
								confirmLabel: "Save template",
								faceId: false,
								run: async () => {
									await api.saveQuoteTemplate(estimateId, name);
									return `Saved as "${name}". Start a new estimate from it with "From a template".`;
								},
							}),
						);
					}}
					testID="estimate-template-save"
				/>
				<Button label="Cancel" kind="secondary" onPress={() => setNaming(false)} />
			</Sheet>
			{act.sheets}
		</Screen>
	);
}
