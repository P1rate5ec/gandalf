import { useLocalSearchParams, useRouter } from "expo-router";
import { memo, useCallback, useState } from "react";
import { Linking, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { isApiError } from "../api/client";
import type { Approval, ThreadItem } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { decide, OUTCOME_WORDS, shownDigest } from "../lib/approve";
import type { BiometricResult } from "../lib/biometric";
import { CHANNEL_LABEL, deliveryLabel, displayName, formatMoney, formatWhen, redactCards, telUrl } from "../lib/format";
import { afterSheet, useFaceId } from "../lib/guard";
import { refusalWords } from "../lib/refusals";
import { OfflineNote } from "../offline/ui";
import { useLive } from "../session/LiveContext";
import { useSession } from "../session/SessionContext";
import {
	Button,
	Card,
	ConfirmSheet,
	ErrorView,
	Field,
	Icon,
	LoadingView,
	Notice,
	Pill,
	Row,
	Screen,
	ScreenHeader,
	SectionTitle,
	Sheet,
	Txt,
} from "../ui/components";
import { radius, space, TAP, useTheme } from "../ui/theme";
import { CHANNEL_ICON } from "./InboxScreen";
import { ComposeSheet } from "./parts/ComposeSheet";

const STATE_TONE = { draft: "plain", awaiting_approval: "accent", sent: "good", simulated: "sim", failed: "danger" } as const;

type DraftActs = { approval: Approval | undefined; onEdit: () => void; onRelease: () => void; onDrop: () => void; busy: boolean };

export function Bubble({ item, onApprove, draft }: { item: ThreadItem; onApprove: () => void; draft?: DraftActs }) {
	const t = useTheme();
	const tz = useBusinessTz();
	const label = deliveryLabel(item.state);
	const meta = `${CHANNEL_LABEL[item.channel]} · ${formatWhen(item.at, tz)}`;
	if (item.direction === "note") {
		return (
			<View style={[styles.note, { backgroundColor: t.cardAlt }]} accessible accessibilityLabel={`Note. ${item.text}`}>
				<Icon name="document-text-outline" size={16} color={t.muted} />
				<Txt variant="small" muted style={{ flex: 1 }}>
					{redactCards(item.text)}
				</Txt>
			</View>
		);
	}
	const out = item.direction === "out";
	const pending = item.state === "draft" || item.state === "awaiting_approval";
	return (
		<View style={{ alignItems: out ? "flex-end" : "flex-start", gap: 4 }} testID={`item-${item.id}`}>
			<View
				accessible
				accessibilityLabel={`${out ? "You" : "Them"}, ${meta}. ${item.text}${label ? `. ${label}` : ""}`}
				style={[
					styles.bubble,
					out
						? { backgroundColor: pending ? t.card : t.bubbleOut, borderColor: pending ? t.accent : t.bubbleOut, borderStyle: pending ? "dashed" : "solid" }
						: { backgroundColor: t.bubbleIn, borderColor: t.separator },
				]}
			>
				<View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
					<Icon name={CHANNEL_ICON[item.channel] ?? "chatbubble"} size={14} color={out && !pending ? t.onBubbleOut : t.muted} />
					<Txt variant="tiny" color={out && !pending ? t.onBubbleOut : t.muted}>
						{meta}
					</Txt>
				</View>
				<Txt color={out && !pending ? t.onBubbleOut : t.text}>{redactCards(item.text)}</Txt>
			</View>
			{label ? (
				<View style={{ flexDirection: "row", gap: space.s, alignItems: "center" }}>
					<Pill label={label} tone={item.state ? STATE_TONE[item.state] : "plain"} />
					{item.state === "awaiting_approval" && !draft?.approval ? (
						<Pressable onPress={onApprove} accessibilityRole="button" accessibilityLabel="Open in Approve" hitSlop={12}>
							<Txt variant="small" color={t.primary} style={{ fontWeight: "700" }}>
								Review
							</Txt>
						</Pressable>
					) : null}
				</View>
			) : null}
			{item.state === "awaiting_approval" && draft?.approval ? (
				<View style={{ flexDirection: "row", gap: space.s }} testID={`draft-${item.id}`}>
					<Button label="Edit" kind="secondary" icon="pencil" onPress={draft.onEdit} disabled={draft.busy} style={styles.small} testID={`edit-${item.id}`} />
					<Button
						label="Drop"
						kind="secondary"
						icon="trash-outline"
						onPress={draft.onDrop}
						disabled={draft.busy}
						style={styles.small}
						testID={`drop-${item.id}`}
					/>
					<Button label="Send" kind="good" icon="scan" onPress={draft.onRelease} busy={draft.busy} style={styles.small} testID={`release-${item.id}`} />
				</View>
			) : null}
		</View>
	);
}

type DraftAct = "edit" | "approve" | "decline";

/**
 * One message with its draft actions. Memoised with stable callbacks (D-172): typing a reply renders
 * the reply box, not every message of a long conversation.
 */
const ThreadBubble = memo(function ThreadBubble({
	item,
	approval,
	busy,
	onApprove,
	onAct,
}: {
	item: ThreadItem;
	approval: Approval | undefined;
	busy: boolean;
	onApprove: () => void;
	onAct: (act: DraftAct, item: ThreadItem, approval: Approval) => void;
}) {
	return (
		<Bubble
			item={item}
			onApprove={onApprove}
			draft={
				approval
					? {
							approval,
							busy,
							onEdit: () => onAct("edit", item, approval),
							onRelease: () => onAct("approve", item, approval),
							onDrop: () => onAct("decline", item, approval),
						}
					: undefined
			}
		/>
	);
});

const mono = Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" });

export default function ThreadScreen({ confirm }: { confirm?: (p: string) => Promise<BiometricResult> }) {
	const { contactId } = useLocalSearchParams<{ contactId: string }>();
	const router = useRouter();
	const t = useTheme();
	const id = String(contactId ?? "");
	const { api, me } = useSession();
	const live = useLive();
	const face = useFaceId(confirm);
	const r = useResource(async (x) => {
		const [thread, waiting] = await Promise.all([x.thread(id), x.approvals().catch(() => null)]);
		return { ...thread, waiting: waiting?.approvals ?? [] };
	}, id);
	const [composing, setComposing] = useState(false);
	const [editing, setEditing] = useState<{ item: ThreadItem; approval: Approval } | null>(null);
	const [words, setWords] = useState("");
	const [asking, setAsking] = useState<{ item: ThreadItem; approval: Approval; answer: "approve" | "decline" } | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);
	const [reply, setReply] = useState("");
	const [replying, setReplying] = useState(false);
	const approvalOf = (item: ThreadItem) => r.data?.waiting.find((a) => a.id === `message:${item.id}`);
	const openApprove = useCallback(() => router.push("/approve" as never), [router]);
	const act = useCallback((what: DraftAct, item: ThreadItem, approval: Approval) => {
		if (what === "edit") {
			setWords(item.text);
			setEditing({ item, approval });
		} else setAsking({ item, approval, answer: what });
	}, []);

	const answer = async (item: ThreadItem, a: Approval, ans: "approve" | "decline") => {
		setBusy(item.id);
		setNotice(null);
		try {
			// Release and drop both go to a customer's message: Face ID for both (contract v2).
			if (ans === "decline") {
				const b = await face.check(`Drop the message to ${title}`);
				if (!b.ok) return setNotice({ text: b.message, tone: "danger" });
			}
			const res = await decide(api, a, ans, face.check);
			if (!res.done) return setNotice({ text: res.message, tone: "danger" });
			const sim = res.outcome === "approved" && me?.simulation ? " Simulation: nothing real was sent." : "";
			setNotice({
				text:
					res.outcome === "approved"
						? `Approved to send.${sim}`
						: ans === "decline" && res.outcome === "declined"
							? "Dropped. It won't go out."
							: OUTCOME_WORDS[res.outcome],
				tone: res.outcome === "approved" || res.outcome === "declined" ? "good" : "danger",
			});
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
		} finally {
			setBusy(null);
			void r.refresh();
			void live.refreshApprovals();
		}
	};

	const saveEdit = async () => {
		if (!editing) return;
		const { item, approval } = editing;
		setEditing(null);
		setBusy(item.id);
		setNotice(null);
		try {
			const digest = await shownDigest(approval);
			if (!digest)
				return setNotice({
					text: "What the computer sent doesn't match its own fingerprint, so the phone can't change it. Change it on the computer.",
					tone: "danger",
				});
			const res = await api.changeMessage(item.id, digest, words.trim());
			setNotice(
				res.outcome === "changed_words" ? { text: "Changed. The new words wait in Approve.", tone: "good" } : { text: OUTCOME_WORDS.changed, tone: "danger" },
			);
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
		} finally {
			setBusy(null);
			void r.refresh();
		}
	};
	/** A text reply to their last text: a draft that waits for the owner's yes, like any message. */
	const sendReply = async () => {
		const body = reply.trim();
		if (!body) return;
		setReplying(true);
		setNotice(null);
		try {
			await api.replyInThread(id, body);
			setReply("");
			setNotice({ text: "Reply drafted. Send it from here or from Approve; nothing goes out until you do.", tone: "good" });
			void r.refresh();
			void live.refreshApprovals();
		} catch (e) {
			setNotice({ text: isApiError(e) && e.kind === "server" && e.message && e.status !== 404 ? e.message : refusalWords(e), tone: "danger" });
		} finally {
			setReplying(false);
		}
	};
	const theyTexted = !!r.data?.items.some((it) => it.direction === "in" && it.channel === "sms");
	const title = r.data ? displayName(r.data.contact.name, r.data.contact.phone) : "Conversation";
	const phone = r.data?.contact.phone ?? null;
	const tel = phone ? telUrl(phone) : null;
	return (
		<Screen>
			<ScreenHeader
				title={title}
				back
				right={
					tel ? (
						<Pressable
							onPress={() => void Linking.openURL(tel)}
							accessibilityRole="button"
							accessibilityLabel={`Call ${title}`}
							style={[styles.callBtn, { backgroundColor: t.primary }]}
							testID="call-button"
						>
							<Icon name="call" size={22} color={t.onPrimary} />
						</Pressable>
					) : null
				}
			/>
			<OfflineNote data={r.data} />
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="thread-notice" /> : null}
			{r.loading ? (
				<LoadingView />
			) : !r.data ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ paddingBottom: space.xxl }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
				>
					<View style={{ paddingHorizontal: space.l }}>
						<Card style={{ padding: 0, gap: 0 }}>
							{phone ? (
								<Row
									icon="call"
									title={phone}
									detail="Tap to call"
									onPress={tel ? () => void Linking.openURL(tel) : undefined}
									accessibilityLabel={`Call ${phone}`}
								/>
							) : (
								<Row icon="call-outline" title="No phone number yet" />
							)}
							<Row divider icon="mail-outline" title={r.data.contact.email ?? "No email yet"} />
							<Row divider icon="location-outline" title={r.data.contact.address ?? "Address not set yet"} />
						</Card>
					</View>
					{r.data.open_jobs.length > 0 ? (
						<>
							<SectionTitle>Open jobs</SectionTitle>
							<View style={{ paddingHorizontal: space.l }}>
								<Card style={{ padding: 0, gap: 0 }}>
									{r.data.open_jobs.map((j, i) => (
										<Row
											divider={i > 0}
											key={j.id}
											icon="hammer-outline"
											title={j.title}
											detail={`${j.stage}${j.value ? ` · ${formatMoney(j.value)}` : ""}`}
											onPress={() => router.push(`/jobs/${encodeURIComponent(j.id)}` as never)}
										/>
									))}
								</Card>
							</View>
						</>
					) : null}
					<SectionTitle>Conversation</SectionTitle>
					<View style={{ paddingHorizontal: space.l, gap: space.m }}>
						{r.data.items.length === 0 ? (
							<Txt muted>Nothing here yet.</Txt>
						) : (
							r.data.items.map((it) => (
								<ThreadBubble
									key={it.id}
									item={it}
									approval={it.state === "awaiting_approval" ? approvalOf(it) : undefined}
									busy={busy === it.id}
									onApprove={openApprove}
									onAct={act}
								/>
							))
						)}
					</View>
					{theyTexted && r.data.contact.phone ? (
						<View style={{ paddingHorizontal: space.l, paddingTop: space.l, gap: space.s }} testID="thread-reply">
							<Field label="Reply by text" value={reply} onChangeText={setReply} multiline maxLength={1000} testID="thread-reply-words" />
							<Button
								label="Draft the reply"
								icon="chatbubble-outline"
								onPress={() => void sendReply()}
								disabled={!reply.trim()}
								busy={replying}
								testID="thread-reply-send"
							/>
						</View>
					) : null}
					<View style={{ padding: space.l }}>
						<Button label="Write a message" kind="secondary" icon="create-outline" onPress={() => setComposing(true)} testID="thread-compose" />
					</View>
				</ScrollView>
			)}
			{r.data ? (
				<ComposeSheet
					visible={composing}
					contactId={r.data.contact.id}
					name={title}
					hasPhone={!!r.data.contact.phone}
					hasEmail={!!r.data.contact.email}
					onClose={() => setComposing(false)}
					onDrafted={() => {
						setComposing(false);
						setNotice({ text: "Draft saved. Send it from here or from Approve; nothing goes out until you do.", tone: "good" });
						void r.refresh();
						void live.refreshApprovals();
					}}
				/>
			) : null}
			<Sheet visible={editing !== null} title="Change the words" detail="Now waiting to go out, exactly:" onClose={() => setEditing(null)}>
				<View style={[styles.payload, { backgroundColor: t.cardAlt, borderColor: t.border }]}>
					<Txt variant="small" style={{ fontFamily: mono }} testID="edit-shown">
						{editing?.approval.payload ?? ""}
					</Txt>
				</View>
				<Field label="New words" value={words} onChangeText={setWords} multiline maxLength={4000} testID="edit-words" />
				<Button
					label="Save the new words"
					icon="checkmark"
					onPress={() => void saveEdit()}
					disabled={!words.trim() || words.trim() === editing?.item.text}
					testID="edit-save"
				/>
				<Button label="Cancel" kind="secondary" onPress={() => setEditing(null)} />
			</Sheet>
			<ConfirmSheet
				visible={asking !== null}
				title={asking?.answer === "approve" ? "Send this message?" : "Drop this message?"}
				detail={asking?.approval.payload ?? ""}
				confirmLabel={asking?.answer === "approve" ? "Send it" : "Drop it"}
				danger={asking?.answer === "decline"}
				onCancel={() => setAsking(null)}
				onConfirm={() => {
					const x = asking;
					setAsking(null);
					if (x) afterSheet(() => void answer(x.item, x.approval, x.answer));
				}}
			/>
			{face.sheet}
		</Screen>
	);
}

const styles = StyleSheet.create({
	small: { flex: 1, minHeight: 44, paddingHorizontal: space.s },
	payload: { borderRadius: radius.s, borderWidth: StyleSheet.hairlineWidth, padding: space.m },
	bubble: { maxWidth: "88%", borderRadius: radius.l, padding: space.m, paddingHorizontal: space.l, borderWidth: StyleSheet.hairlineWidth, gap: 4 },
	note: { flexDirection: "row", gap: space.s, padding: space.m, borderRadius: radius.s, alignItems: "flex-start" },
	callBtn: { width: TAP, height: TAP, borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
});
