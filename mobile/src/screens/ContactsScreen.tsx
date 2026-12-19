import { useRouter } from "expo-router";
import { memo, useCallback, useEffect, useState } from "react";
import { FlatList, type ListRenderItem, RefreshControl, TextInput, View } from "react-native";
import type { ContactSummary } from "../api/types";
import { useResource } from "../hooks/useResource";
import { displayName, formatPhone } from "../lib/format";
import { OfflineNote } from "../offline/ui";
import { EmptyView, Icon, Loaded, Row, Screen, ScreenHeader } from "../ui/components";
import { LIST_TUNING } from "../ui/listPerf";
import { radius, space, TAP, useTheme } from "../ui/theme";

/** One contact; renders again only when its own details change, not on each letter typed (D-172). */
const ContactRow = memo(function ContactRow({ c, first, onOpen }: { c: ContactSummary; first: boolean; onOpen: (id: string) => void }) {
	return (
		<Row
			divider={!first}
			icon="person-outline"
			title={displayName(c.name, c.phone)}
			detail={(c.name?.trim() ? [c.phone && formatPhone(c.phone), c.email] : ["No name yet", c.email]).filter(Boolean).join(" · ") || "No number or email yet"}
			onPress={() => onOpen(c.id)}
			testID={`contact-${c.id}`}
		/>
	);
});

const contactKey = (c: ContactSummary) => c.id;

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
	const open = useCallback((id: string) => router.push(`/contacts/${encodeURIComponent(id)}` as never), [router]);
	const renderItem = useCallback<ListRenderItem<ContactSummary>>(({ item, index }) => <ContactRow c={item} first={index === 0} onOpen={open} />, [open]);
	return (
		<Screen>
			<ScreenHeader title="Contacts" back />
			<OfflineNote data={r.data} />
			<View style={{ paddingHorizontal: space.l, paddingBottom: space.s }}>
				<View
					style={{
						flexDirection: "row",
						alignItems: "center",
						gap: space.s,
						borderWidth: 1,
						borderColor: t.border,
						backgroundColor: t.card,
						borderRadius: radius.pill,
						paddingHorizontal: space.l,
						minHeight: TAP,
					}}
				>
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
						keyExtractor={contactKey}
						renderItem={renderItem}
						{...LIST_TUNING}
						keyboardShouldPersistTaps="handled"
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
						ListEmptyComponent={<EmptyView icon="people-outline" title={q ? "No one matches" : "No contacts yet"} />}
					/>
				)}
			</Loaded>
		</Screen>
	);
}
