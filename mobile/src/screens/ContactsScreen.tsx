import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { FlatList, RefreshControl, TextInput, View } from "react-native";
import { useResource } from "../hooks/useResource";
import { displayName, formatPhone } from "../lib/format";
import { EmptyView, Icon, Loaded, Row, Screen, ScreenHeader } from "../ui/components";
import { radius, space, TAP, useTheme } from "../ui/theme";
import { OfflineNote } from "../offline/ui";

export default function ContactsScreen() {
	const router = useRouter();
	const t = useTheme();
	const [typed, setTyped] = useState("");
	const [q, setQ] = useState("");
	useEffect(() => {
		const id = setTimeout(() => setQ(typed.trim()), 300);
		return () => clearTimeout(id);
	}, [typed]);
	const r = useResource((api) => api.contacts(q || undefined), q);
	return (
		<Screen>
			<ScreenHeader title="Contacts" back />
			<OfflineNote data={r.data} />
			<View style={{ paddingHorizontal: space.l, paddingBottom: space.s }}>
				<View style={{ flexDirection: "row", alignItems: "center", gap: space.s, borderWidth: 1, borderColor: t.border, backgroundColor: t.card, borderRadius: radius.pill, paddingHorizontal: space.l, minHeight: TAP }}>
					<Icon name="search" size={20} color={t.muted} />
					<TextInput
						value={typed}
						onChangeText={setTyped}
						placeholder="Name, number or email"
						placeholderTextColor={t.muted}
						style={{ flex: 1, fontSize: 17, color: t.text, minHeight: TAP - 4 }}
						accessibilityLabel="Search contacts"
						autoCorrect={false}
						maxLength={100}
						testID="contacts-search"
					/>
				</View>
			</View>
			<Loaded r={r}>
				{(d) => (
					<FlatList
						data={d.contacts}
						keyExtractor={(c) => c.id}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
						ListEmptyComponent={<EmptyView icon="people-outline" title={q ? "No one matches" : "No contacts yet"} />}
						renderItem={({ item: c, index }) => (
							<Row
								divider={index > 0}
								icon="person-outline"
								title={displayName(c.name, c.phone)}
								detail={(c.name?.trim() ? [c.phone && formatPhone(c.phone), c.email] : ["No name yet", c.email]).filter(Boolean).join(" · ") || "No number or email yet"}
								onPress={() => router.push(`/contacts/${encodeURIComponent(c.id)}` as never)}
								testID={`contact-${c.id}`}
							/>
						)}
					/>
				)}
			</Loaded>
		</Screen>
	);
}
