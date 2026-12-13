import { useLocalSearchParams, useRouter } from "expo-router";
import { Linking, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { displayName, formatTime, plainWord, redactCards, telUrl } from "../lib/format";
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
	return (
		<Screen>
			<ScreenHeader title={c ? displayName(c.contact, c.from) : "Call"} back subtitle={c ? callDetail(c, tz) : undefined} />
			<Loaded r={r}>
				{(c) => (
					<ScrollView contentContainerStyle={{ paddingBottom: space.xxl }} refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}>
						<View style={{ paddingHorizontal: space.l, gap: space.s }}>
							<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
								{c.urgent ? <Pill label="Urgent" tone="danger" /> : null}
								{c.simulated ? <Pill label="Practice call" tone="sim" /> : null}
								{!c.note.ended ? <Pill label="Still on the line" tone="accent" /> : null}
								{c.end_reason ? <Pill label={plainWord(c.end_reason)} /> : null}
							</View>
							<Card tone={c.urgent ? "accent" : "plain"} >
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
									<Button label="Contact" kind="secondary" icon="person-outline" onPress={() => router.push(`/contacts/${encodeURIComponent(c.contact_id!)}` as never)} style={{ flex: 1 }} testID="call-contact" />
								) : null}
							</View>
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
												style={[styles.turn, caller ? { backgroundColor: t.card, borderColor: t.border } : { backgroundColor: t.primarySoft, borderColor: t.primarySoft }]}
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
