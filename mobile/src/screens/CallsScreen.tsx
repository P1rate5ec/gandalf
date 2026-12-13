import { useRouter } from "expo-router";
import { useState } from "react";
import { FlatList, RefreshControl, View } from "react-native";
import type { CallSummary } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { displayName, formatDuration, formatWhen } from "../lib/format";
import { useSession } from "../session/SessionContext";
import { Button, EmptyView, Loaded, Pill, Row, Screen, ScreenHeader } from "../ui/components";
import { space, useTheme } from "../ui/theme";

/** One line about a call. How it ended is long and gets cut, so the call page shows it as a pill instead. */
export function callDetail(c: CallSummary, tz: string): string {
	return [formatWhen(c.started_at, tz), c.direction === "out" ? "Outgoing" : "Incoming", formatDuration(c.started_at, c.ended_at)]
		.filter(Boolean)
		.join(" · ");
}

export default function CallsScreen() {
	const router = useRouter();
	const t = useTheme();
	const tz = useBusinessTz();
	const { api } = useSession();
	const r = useResource((x) => x.calls());
	const [more, setMore] = useState<CallSummary[]>([]);
	const [next, setNext] = useState<string | null | undefined>(undefined);
	const [busy, setBusy] = useState(false);
	const cursor = next === undefined ? (r.data?.next_before ?? null) : next;

	const loadMore = async () => {
		if (!cursor) return;
		setBusy(true);
		try {
			const page = await api.calls(cursor);
			setMore((m) => [...m, ...page.calls]);
			setNext(page.next_before);
		} finally {
			setBusy(false);
		}
	};

	return (
		<Screen>
			<ScreenHeader title="Calls" back subtitle="Every call the receptionist took, newest first" />
			<Loaded r={r}>
				{(d) => (
					<FlatList
						data={[...d.calls, ...more]}
						keyExtractor={(c) => c.id}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
						ListEmptyComponent={<EmptyView icon="call-outline" title="No calls yet" detail="Calls show up here as the receptionist takes them." />}
						renderItem={({ item: c, index }) => (
							<Row
								divider={index > 0}
								icon={c.urgent ? "alert-circle" : c.direction === "out" ? "arrow-redo-outline" : "call-outline"}
								iconColor={c.urgent ? t.danger : undefined}
								title={displayName(c.contact, c.from)}
								detail={callDetail(c, tz)}
								right={
									<View style={{ gap: 4, alignItems: "flex-end" }}>
										{c.urgent ? <Pill label="Urgent" tone="danger" /> : null}
										{c.simulated ? <Pill label="Practice" tone="sim" /> : null}
									</View>
								}
								onPress={() => router.push(`/calls/${encodeURIComponent(c.id)}` as never)}
								testID={`call-${c.id}`}
							/>
						)}
						ListFooterComponent={
							cursor ? (
								<View style={{ padding: space.l }}>
									<Button label="Older calls" kind="secondary" onPress={() => void loadMore()} busy={busy} />
								</View>
							) : undefined
						}
					/>
				)}
			</Loaded>
		</Screen>
	);
}
