import { useRouter } from "expo-router";
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from "react-native";
import type { Channel, ThreadSummary } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { CHANNEL_LABEL, displayName, formatShort, initials, redactCards } from "../lib/format";
import { EmptyView, ErrorView, Icon, type IconName, LoadingView, Pill, Screen, ScreenHeader, Txt } from "../ui/components";
import { space, TAP, useTheme } from "../ui/theme";
import { OfflineNote } from "../offline/ui";

export const CHANNEL_ICON: Record<Channel, IconName> = {
	call: "call",
	sms: "chatbubble",
	whatsapp: "logo-whatsapp",
	email: "mail",
	web_chat: "globe",
};

function ThreadRow({ th, onPress }: { th: ThreadSummary; onPress: () => void }) {
	const t = useTheme();
	const tz = useBusinessTz();
	const name = displayName(th.name, th.phone);
	return (
		<Pressable
			onPress={onPress}
			accessibilityRole="button"
			accessibilityLabel={`${name}${th.unread ? ", unread" : ""}${th.needs_reply ? ", needs a reply" : ""}. ${CHANNEL_LABEL[th.last_channel]}: ${th.last_text}`}
			testID={`thread-${th.contact_id}`}
			style={({ pressed }) => [styles.row, { borderColor: t.border, backgroundColor: pressed ? t.cardAlt : "transparent" }]}
		>
			<View style={[styles.avatar, { backgroundColor: th.name ? t.primarySoft : t.cardAlt }]}>
				<Txt variant="heading" color={th.name ? t.primary : t.muted}>
					{initials(th.name)}
				</Txt>
				{th.unread ? <View style={[styles.dot, { backgroundColor: t.accent, borderColor: t.bg }]} /> : null}
			</View>
			<View style={{ flex: 1, gap: 2 }}>
				<View style={{ flexDirection: "row", alignItems: "center", gap: space.s }}>
					<Txt variant="heading" numberOfLines={1} style={{ flex: 1, fontWeight: th.unread ? "800" : "600" }}>
						{name}
					</Txt>
					<Txt variant="small" muted>
						{formatShort(th.last_at, tz)}
					</Txt>
				</View>
				<View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
					<Icon name={CHANNEL_ICON[th.last_channel] ?? "chatbubble"} size={15} color={t.muted} />
					<Txt variant="small" muted numberOfLines={2} style={{ flex: 1 }}>
						{redactCards(th.last_text)}
					</Txt>
				</View>
				{th.needs_reply ? <Pill label="Needs a reply" tone="accent" /> : null}
			</View>
		</Pressable>
	);
}

export default function InboxScreen() {
	const router = useRouter();
	const t = useTheme();
	const r = useResource((api) => api.inbox());
	return (
		<Screen>
			<ScreenHeader title="Inbox" back subtitle="Calls, texts and email, by person" />
			<OfflineNote data={r.data} />
			<View style={styles.chips}>
				{(
					[
						["Calls", "call-outline", "/calls"],
						["Contacts", "people-outline", "/contacts"],
						["Leads", "person-add-outline", "/leads"],
					] as const
				).map(([label, icon, href]) => (
					<Pressable
						key={href}
						onPress={() => router.push(href as never)}
						accessibilityRole="button"
						accessibilityLabel={label}
						testID={`inbox-${label.toLowerCase()}`}
						style={({ pressed }) => [styles.chip, { borderColor: t.border, backgroundColor: pressed ? t.cardAlt : t.card }]}
					>
						<Icon name={icon} size={18} color={t.primary} />
						<Txt variant="small" style={{ fontWeight: "700" }}>
							{label}
						</Txt>
					</Pressable>
				))}
			</View>
			{r.loading ? (
				<LoadingView />
			) : !r.data ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<FlatList
					data={r.data.threads}
					keyExtractor={(x) => x.contact_id}
					renderItem={({ item }) => <ThreadRow th={item} onPress={() => router.push(`/thread/${encodeURIComponent(item.contact_id)}` as never)} />}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
					ListEmptyComponent={<EmptyView icon="chatbubbles-outline" title="No conversations yet" detail="Calls and messages show up here as they come in." />}
				/>
			)}
		</Screen>
	);
}

const styles = StyleSheet.create({
	chips: { flexDirection: "row", gap: space.s, paddingHorizontal: space.l, paddingBottom: space.s },
	chip: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderWidth: 1, borderRadius: 999, minHeight: 44 },
	row: { flexDirection: "row", gap: space.m, paddingHorizontal: space.l, paddingVertical: space.m, borderBottomWidth: StyleSheet.hairlineWidth, minHeight: TAP + 20 },
	avatar: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center" },
	dot: { position: "absolute", top: 0, right: 0, width: 14, height: 14, borderRadius: 7, borderWidth: 2 },
});
