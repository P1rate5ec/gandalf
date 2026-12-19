import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Linking, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { displayName, formatTime, plainWord, redactCards, telUrl } from "../lib/format";
import { refusalWords } from "../lib/refusals";
import { useSession } from "../session/SessionContext";
import { Button, Card, Icon, Loaded, Pill, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { radius, space, useTheme } from "../ui/theme";
import { callDetail } from "./CallsScreen";

export default function CallScreen() {
	const { id } = useLocalSearchParams<{ id: string }>();
	const callId = String(id ?? "");
	const router = useRouter();
	const t = useTheme();
	const tz = useBusinessTz();
	const r = useResource((api) => api.call(callId), callId);
	const c = r.data;
	const tel = c?.from ? telUrl(c.from) : null;
	const { api } = useSession();
	const [busy, setBusy] = useState<"block" | "unblock" | "not_spam" | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	// D-188: block or unblock this call's number, or say it is not spam. Nothing is deleted.
	const act = async (what: "block" | "unblock" | "not_spam") => {
		setBusy(what);
		setProblem(null);
		try {
			if (what === "block") await api.blockNumber(callId);
			else if (what === "unblock") await api.unblockNumber(callId);
			else await api.callNotSpam(callId);
			await r.refresh();
		} catch (e) {
			setProblem(refusalWords(e));
		} finally {
			setBusy(null);
		}
	};
	return (
		<Screen>
			<ScreenHeader title={c ? displayName(c.contact, c.from) : "Call"} back subtitle={c ? callDetail(c, tz) : undefined} />
			<Loaded r={r}>
				{(c) => (
					<ScrollView
						contentContainerStyle={{ paddingBottom: space.xxl }}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
					>
						<View style={{ paddingHorizontal: space.l, gap: space.s }}>
							<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
								{c.urgent ? <Pill label="Urgent" tone="danger" /> : null}
								{c.simulated ? <Pill label="Practice call" tone="sim" /> : null}
								{!c.note.ended ? <Pill label="Still on the line" tone="accent" /> : null}
								{c.end_reason ? <Pill label={plainWord(c.end_reason)} /> : null}
								{c.spam?.reason ? <Pill label="Spam" tone="danger" /> : null}
								{c.spam?.blocked ? <Pill label="Number blocked" /> : null}
							</View>
							<Card tone={c.urgent ? "accent" : "plain"}>
								<View style={{ flexDirection: "row", gap: space.s, alignItems: "center" }}>
									<Icon name="reader-outline" size={18} color={t.primary} />
									<Txt variant="tiny" color={t.primary} style={{ textTransform: "uppercase" }}>
										Call note
									</Txt>
								</View>
								<Txt testID="call-note-left">{c.note.left ? redactCards(c.note.left) : "Nothing was left behind by this call."}</Txt>
								{c.note.summary ? (
									<Txt muted testID="call-note-summary">
										{redactCards(c.note.summary)}
									</Txt>
								) : null}
							</Card>
							<View style={{ flexDirection: "row", gap: space.s }}>
								{tel ? <Button label="Call back" icon="call" onPress={() => void Linking.openURL(tel)} style={{ flex: 1 }} /> : null}
								{c.contact_id ? (
									<Button
										label="Contact"
										kind="secondary"
										icon="person-outline"
										onPress={() => router.push(`/contacts/${encodeURIComponent(c.contact_id!)}` as never)}
										style={{ flex: 1 }}
										testID="call-contact"
									/>
								) : null}
							</View>
							{c.spam ? (
								<Card>
									<View testID="call-spam" />
									<Txt testID="call-spam-words">
										{c.spam.words ??
											(c.spam.blocked ? "This number is blocked: its next calls are answered, then kept out of your leads and tasks." : "Not spam.")}
									</Txt>
									{c.spam.words ? (
										<Txt variant="tiny" muted>
											The call and what it left are kept; it is only left out of your lists. An emergency is never spam.
										</Txt>
									) : null}
									<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
										{c.spam.blocked ? (
											<Button
												label="Unblock number"
												kind="secondary"
												icon="lock-open-outline"
												busy={busy === "unblock"}
												onPress={() => void act("unblock")}
												testID="call-unblock"
											/>
										) : c.spam.can_block ? (
											<Button
												label="Block number"
												kind="secondary"
												icon="ban-outline"
												busy={busy === "block"}
												onPress={() => void act("block")}
												testID="call-block"
											/>
										) : null}
										{c.spam.reason ? (
											<Button
												label="Not spam"
												kind="secondary"
												icon="checkmark-outline"
												busy={busy === "not_spam"}
												onPress={() => void act("not_spam")}
												testID="call-not-spam"
											/>
										) : null}
									</View>
									{problem ? (
										<Txt color={t.danger} testID="call-spam-problem">
											{problem}
										</Txt>
									) : null}
								</Card>
							) : null}
						</View>
						<SectionTitle>What was said</SectionTitle>
						<View style={{ paddingHorizontal: space.l, gap: space.s }}>
							{c.turns.length === 0 ? (
								<Txt muted>No words were recorded on this call.</Txt>
							) : (
								c.turns.map((turn, i) => {
									const caller = turn.role === "caller";
									return (
										<View key={`${turn.at}_${i}`} style={{ alignItems: caller ? "flex-start" : "flex-end" }}>
											<View
												accessible
												accessibilityLabel={`${caller ? "Caller" : "Receptionist"}: ${turn.text}`}
												style={[
													styles.turn,
													caller ? { backgroundColor: t.card, borderColor: t.border } : { backgroundColor: t.primarySoft, borderColor: t.primarySoft },
												]}
											>
												<Txt variant="tiny" muted>
													{`${caller ? "Caller" : "Receptionist"} · ${formatTime(turn.at, tz)}`}
												</Txt>
												<Txt>{redactCards(turn.text)}</Txt>
											</View>
										</View>
									);
								})
							)}
						</View>
					</ScrollView>
				)}
			</Loaded>
		</Screen>
	);
}

const styles = StyleSheet.create({
	turn: { maxWidth: "88%", borderRadius: radius.m, padding: space.m, borderWidth: StyleSheet.hairlineWidth, gap: 2 },
});
