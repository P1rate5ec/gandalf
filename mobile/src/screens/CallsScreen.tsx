import { useRouter } from "expo-router";
import { memo, useCallback, useMemo, useState } from "react";
import { FlatList, type ListRenderItem, RefreshControl, View } from "react-native";
import type { CallSummary } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { displayName, formatDuration, formatWhen } from "../lib/format";
import { useSession } from "../session/SessionContext";
import { Button, EmptyView, Loaded, Pill, Row, Screen, ScreenHeader } from "../ui/components";
import { LIST_TUNING } from "../ui/listPerf";
import { space, useTheme } from "../ui/theme";

/** One line about a call. How it ended is long and gets cut, so the call page shows it as a pill instead. */
export function callDetail(c: Omit<CallSummary, "spam">, tz: string): string {
	return [formatWhen(c.started_at, tz), c.direction === "out" ? "Outgoing" : "Incoming", formatDuration(c.started_at, c.ended_at)]
		.filter(Boolean)
		.join(" · ");
}

/** One call; renders again only when its own details change (D-172). */
const CallRow = memo(function CallRow({ c, first, tz, onOpen }: { c: CallSummary; first: boolean; tz: string; onOpen: (id: string) => void }) {
	const t = useTheme();
	return (
		<Row
			divider={!first}
			icon={c.urgent ? "alert-circle" : c.direction === "out" ? "arrow-redo-outline" : "call-outline"}
			iconColor={c.urgent ? t.danger : undefined}
			title={displayName(c.contact, c.from)}
			detail={callDetail(c, tz)}
			right={
				<View style={PILLS}>
					{c.urgent ? <Pill label="Urgent" tone="danger" /> : null}
					{c.simulated ? <Pill label="Practice" tone="sim" /> : null}
					{c.spam && !c.urgent ? <Pill label="Spam" /> : null}
				</View>
			}
			onPress={() => onOpen(c.id)}
			testID={`call-${c.id}`}
		/>
	);
});

const PILLS = { gap: 4, alignItems: "flex-end" } as const;
const callKey = (c: CallSummary) => c.id;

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
	const first = r.data?.calls;
	const rows = useMemo(() => (first ? [...first, ...more] : []), [first, more]);
	const open = useCallback((id: string) => router.push(`/calls/${encodeURIComponent(id)}` as never), [router]);
	const renderItem = useCallback<ListRenderItem<CallSummary>>(({ item, index }) => <CallRow c={item} first={index === 0} tz={tz} onOpen={open} />, [tz, open]);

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
				{() => (
					<FlatList
						data={rows}
						keyExtractor={callKey}
						renderItem={renderItem}
						{...LIST_TUNING}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
						ListEmptyComponent={<EmptyView icon="call-outline" title="No calls yet" detail="Calls show up here as the receptionist takes them." />}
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
