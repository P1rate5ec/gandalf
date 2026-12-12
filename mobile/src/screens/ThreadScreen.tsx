import { useLocalSearchParams, useRouter } from "expo-router";
import { Linking, Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import type { ThreadItem } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { CHANNEL_LABEL, deliveryLabel, displayName, formatMoney, formatWhen, redactCards, telUrl } from "../lib/format";
import { Card, ErrorView, Icon, LoadingView, Pill, Row, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { radius, space, TAP, useTheme } from "../ui/theme";
import { CHANNEL_ICON } from "./InboxScreen";

const STATE_TONE = { draft: "plain", awaiting_approval: "accent", sent: "good", simulated: "sim", failed: "danger" } as const;

export function Bubble({ item, onApprove }: { item: ThreadItem; onApprove: () => void }) {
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
						: { backgroundColor: t.bubbleIn, borderColor: t.border },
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
					{item.state === "awaiting_approval" ? (
						<Pressable onPress={onApprove} accessibilityRole="button" accessibilityLabel="Open in Approve" hitSlop={12}>
							<Txt variant="small" color={t.primary} style={{ fontWeight: "700" }}>
								Review
							</Txt>
						</Pressable>
					) : null}
				</View>
			) : null}
		</View>
	);
}

export default function ThreadScreen() {
	const { contactId } = useLocalSearchParams<{ contactId: string }>();
	const router = useRouter();
	const t = useTheme();
	const id = String(contactId ?? "");
	const r = useResource((api) => api.thread(id), id);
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
			{r.loading ? (
				<LoadingView />
			) : !r.data ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ paddingBottom: space.xxl }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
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
							r.data.items.map((it) => <Bubble key={it.id} item={it} onApprove={() => router.push("/approve" as never)} />)
						)}
					</View>
				</ScrollView>
			)}
		</Screen>
	);
}

const styles = StyleSheet.create({
	bubble: { maxWidth: "88%", borderRadius: radius.m, padding: space.m, borderWidth: 1.5, gap: 4 },
	note: { flexDirection: "row", gap: space.s, padding: space.m, borderRadius: radius.s, alignItems: "flex-start" },
	callBtn: { width: TAP, height: TAP, borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
});
