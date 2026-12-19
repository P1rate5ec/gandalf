import { useState } from "react";
import { Platform, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import type { Review, ReviewsView, ReviewWaiting } from "../api/reviews";
import type { Approval, ApprovalAnswer } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { decide, OUTCOME_WORDS } from "../lib/approve";
import type { BiometricResult } from "../lib/biometric";
import { formatWhen } from "../lib/format";
import { useFaceId } from "../lib/guard";
import { refusalWords } from "../lib/refusals";
import { sha256Hex } from "../lib/sha";
import { useLive } from "../session/LiveContext";
import { useSession } from "../session/SessionContext";
import { Button, Card, EmptyView, ErrorView, Field, LoadingView, Notice, Pill, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { space, TAP, useTheme } from "../ui/theme";

/** "2 stars out of 5", or that there are none: the stars are never told by the symbols alone. */
export function starsWords(rating: Review["rating"]): string {
	if (rating === null) return "No stars given";
	return `${rating} star${rating === 1 ? "" : "s"} out of 5`;
}

export function averageWords(tenths: number | null): string {
	return tenths === null ? "No rating yet" : `${Math.floor(tenths / 10)}.${tenths % 10} stars on average`;
}

const GOOGLE_STATE: Record<string, string> = {
	PENDING: "Google is checking it",
	APPROVED: "Shown on Google",
	REJECTED: "Google did not show it",
};

/** The approval Approve would list for this waiting reply: same id, words and digest. */
export function approvalOf(r: Review, w: ReviewWaiting): Approval {
	return {
		id: w.approval_id,
		kind: "review",
		title: "Post this reply on Google?",
		summary: `${r.reviewer ?? "Someone"}, ${starsWords(r.rating)}`,
		payload: w.payload,
		payload_sha256: w.payload_sha256,
		expires_at: w.expires_at,
		needs_face_id: true,
	};
}

/**
 * More > Google reviews (D-167): what customers wrote on Google, newest first. A low rating is
 * flagged until he has seen it. Each reply waits for his yes, by the exact words shown and Face ID,
 * and goes out only while "Post replies you approve" is on. Nothing is posted by itself.
 */
export default function ReviewsScreen({ confirm }: { confirm?: (p: string) => Promise<BiometricResult> }) {
	const t = useTheme();
	const tz = useBusinessTz();
	const { api, mock } = useSession();
	const live = useLive();
	const face = useFaceId(confirm);
	const r = useResource<ReviewsView>((x) => x.reviews());
	const [busy, setBusy] = useState<string | null>(null);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);
	const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);

	const replace = (next: Review) => r.setData((prev) => (prev ? { ...prev, reviews: prev.reviews.map((x) => (x.id === next.id ? next : x)) } : prev));

	const run = async (key: string, fn: () => Promise<string | null>) => {
		setBusy(key);
		setNotice(null);
		try {
			const words = await fn();
			if (words) setNotice({ text: words, tone: "good" });
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
		} finally {
			setBusy(null);
		}
	};

	const answer = (rv: Review, w: ReviewWaiting, a: ApprovalAnswer) =>
		run(`${rv.id}:${a}`, async () => {
			const res = await decide(api, approvalOf(rv, w), a, face.check);
			if (!res.done) {
				setNotice({ text: res.message, tone: "danger" });
				return null;
			}
			void live.refreshApprovals();
			await r.refresh();
			if (res.outcome === "approved") return `Posted on Google. Google may check it before showing it.${mock ? " Practice: nothing real was posted." : ""}`;
			if (res.outcome === "declined") return "Not posted. The reply was set aside.";
			setNotice({ text: OUTCOME_WORDS[res.outcome], tone: "danger" });
			return null;
		});

	const seen = (rv: Review) =>
		run(`${rv.id}:seen`, async () => {
			await api.reviewSeen(rv.id);
			replace({ ...rv, needs_you: false });
			void r.refresh();
			return null;
		});

	const writeForMe = (rv: Review) =>
		run(`${rv.id}:write`, async () => {
			replace((await api.writeReview(rv.id)).review);
			return "A reply is ready for your yes.";
		});

	const saveWords = (rv: Review) =>
		run(`${rv.id}:save`, async () => {
			if (!editing) return null;
			let replacing: { approval_id: string; shown_sha256: string } | null = null;
			if (rv.waiting) {
				// Only the words this phone showed are replaced; a mismatch is not answered.
				const shown = await sha256Hex(rv.waiting.payload);
				if (shown !== rv.waiting.payload_sha256.toLowerCase()) {
					setNotice({ text: "What the computer sent doesn't match its own fingerprint. Change this reply on the computer.", tone: "danger" });
					return null;
				}
				replacing = { approval_id: rv.waiting.approval_id, shown_sha256: shown };
			}
			replace((await api.replyReview(rv.id, editing.text, replacing)).review);
			setEditing(null);
			void live.refreshApprovals();
			return "Your words are saved. They wait for your yes.";
		});

	const data = r.data;
	const conn = data?.connection;
	return (
		<Screen>
			<ScreenHeader title="Google reviews" back subtitle={conn?.business ?? "What customers wrote about you"} />
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="reviews-notice" /> : null}
			{r.loading ? (
				<LoadingView />
			) : !data || !conn ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ paddingBottom: space.xxl, gap: space.m }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
				>
					{conn.state === "not_connected" || conn.state === "needs_reconnect" ? (
						<View style={{ paddingHorizontal: space.l }}>
							<Card>
								<Txt testID="reviews-connect">
									{conn.state === "needs_reconnect"
										? "Google stopped accepting this connection. On your computer, run:"
										: "Google reviews are not connected. On your computer, run:"}
								</Txt>
								<Txt selectable style={styles.command}>
									{conn.connect_command}
								</Txt>
							</Card>
						</View>
					) : (
						<View style={{ paddingHorizontal: space.l }}>
							<Card>
								<Txt variant="heading" testID="reviews-average">
									{averageWords(data.summary.average_tenths)}
								</Txt>
								<Txt variant="small" muted testID="reviews-counts">
									{`${data.summary.total} review${data.summary.total === 1 ? "" : "s"}, ${data.summary.unanswered} without a reply, ${data.summary.replies_waiting} repl${data.summary.replies_waiting === 1 ? "y" : "ies"} waiting for your yes.`}
								</Txt>
								{!conn.reading ? <Txt variant="small">Reading reviews is off. Turn it on in Connections.</Txt> : null}
								{!conn.can_reply ? (
									<Txt variant="small" testID="reviews-cannot-reply">
										Posting replies is off, so a yes can't post anything. Turn on "Post replies you approve" in Connections.
									</Txt>
								) : null}
								{data.summary.last_read_at ? (
									<Txt variant="tiny" muted>
										{`Last read ${formatWhen(data.summary.last_read_at, tz)}`}
									</Txt>
								) : null}
							</Card>
						</View>
					)}
					{data.reviews.length === 0 ? (
						conn.state === "not_connected" ? null : (
							<EmptyView icon="star-outline" title="No reviews read yet" detail="They show here after the computer reads them." />
						)
					) : (
						<View>
							<SectionTitle>Newest first</SectionTitle>
							<View style={{ paddingHorizontal: space.l, gap: space.m }}>
								{data.reviews.map((rv) => {
									const w = rv.waiting;
									const isEditing = editing?.id === rv.id;
									return (
										<Card key={rv.id} tone={rv.needs_you ? "danger" : "plain"}>
											<View testID={`review-${rv.id}`} style={{ gap: space.s }}>
												<View style={styles.head}>
													<View style={{ flex: 1, gap: 2 }}>
														<Txt variant="heading" accessibilityRole="header">
															{rv.reviewer ?? "Someone"}
														</Txt>
														<Txt accessibilityLabel={starsWords(rv.rating)} testID={`review-stars-${rv.id}`}>
															{rv.rating === null ? "No stars" : `${"★".repeat(rv.rating)}${"☆".repeat(5 - rv.rating)}`}
														</Txt>
														<Txt variant="tiny" muted>
															{formatWhen(rv.written_at, tz)}
														</Txt>
													</View>
													{rv.needs_you ? <Pill label="Low rating" tone="danger" /> : null}
												</View>
												{rv.comment ? <Txt>{rv.comment}</Txt> : <Txt muted>No words, only stars.</Txt>}
												{rv.reply ? (
													<View style={[styles.reply, { borderColor: t.border, backgroundColor: t.bg }]}>
														<Txt variant="small" muted>
															{`Your reply${rv.reply.state ? `, ${GOOGLE_STATE[rv.reply.state] ?? rv.reply.state}` : ""}`}
														</Txt>
														<Txt>{rv.reply.comment}</Txt>
													</View>
												) : null}
												{w && !isEditing ? (
													<View style={[styles.reply, { borderColor: t.primary, backgroundColor: t.bg }]} testID={`review-waiting-${rv.id}`}>
														<Txt variant="small" muted>
															{w.written_by === "owner"
																? "Your words, waiting for your yes"
																: `Written for you${w.styled ? " in your style" : ""}, waiting for your yes`}
														</Txt>
														{/* Exactly the words a yes posts (their digest goes with the answer). */}
														<Txt selectable testID={`review-payload-${rv.id}`}>
															{w.payload}
														</Txt>
														<View style={styles.actions}>
															<Button
																label="Post on Google"
																icon="checkmark-outline"
																onPress={() => void answer(rv, w, "approve")}
																disabled={!conn.can_reply || busy !== null}
																busy={busy === `${rv.id}:approve`}
																accessibilityLabel={`Post this reply to ${rv.reviewer ?? "the review"} on Google`}
																testID={`review-approve-${rv.id}`}
															/>
															<Button
																label="Change"
																kind="secondary"
																icon="create-outline"
																onPress={() => setEditing({ id: rv.id, text: w.payload })}
																disabled={busy !== null}
																testID={`review-change-${rv.id}`}
															/>
															<Button
																label="No"
																kind="ghost"
																onPress={() => void answer(rv, w, "decline")}
																disabled={busy !== null}
																busy={busy === `${rv.id}:decline`}
																accessibilityLabel="Don't post this reply"
																testID={`review-decline-${rv.id}`}
															/>
														</View>
													</View>
												) : null}
												{isEditing ? (
													<View style={{ gap: space.s }}>
														<Field
															label="Your reply"
															value={editing.text}
															onChangeText={(text) => setEditing({ id: rv.id, text })}
															multiline
															maxLength={4096}
															testID={`review-edit-${rv.id}`}
														/>
														<View style={styles.actions}>
															<Button
																label="Save my words"
																onPress={() => void saveWords(rv)}
																busy={busy === `${rv.id}:save`}
																disabled={editing.text.trim().length === 0}
																testID={`review-save-${rv.id}`}
															/>
															<Button label="Cancel" kind="ghost" onPress={() => setEditing(null)} />
														</View>
														<Txt variant="tiny" muted>
															Saving doesn't post. Your words then wait for your yes.
														</Txt>
													</View>
												) : null}
												<View style={styles.actions}>
													{!w && !rv.reply && !isEditing ? (
														<>
															<Button
																label="Write a reply for me"
																kind="secondary"
																onPress={() => void writeForMe(rv)}
																busy={busy === `${rv.id}:write`}
																disabled={busy !== null}
																testID={`review-write-${rv.id}`}
															/>
															<Button
																label="Write my own"
																kind="ghost"
																onPress={() => setEditing({ id: rv.id, text: "" })}
																disabled={busy !== null}
																testID={`review-own-${rv.id}`}
															/>
														</>
													) : null}
													{rv.needs_you ? (
														<Button
															label="I've seen it"
															kind="ghost"
															onPress={() => void seen(rv)}
															busy={busy === `${rv.id}:seen`}
															disabled={busy !== null}
															testID={`review-seen-${rv.id}`}
														/>
													) : null}
												</View>
											</View>
										</Card>
									);
								})}
							</View>
						</View>
					)}
				</ScrollView>
			)}
			{face.sheet}
		</Screen>
	);
}

const styles = StyleSheet.create({
	head: { flexDirection: "row", alignItems: "center", gap: space.m, minHeight: TAP },
	reply: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, padding: space.m, gap: space.xs },
	actions: { flexDirection: "row", gap: space.s, flexWrap: "wrap" },
	command: { fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) },
});
