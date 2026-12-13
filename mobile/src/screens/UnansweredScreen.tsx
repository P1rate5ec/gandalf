import { useRouter } from "expo-router";
import { FlatList, RefreshControl, View } from "react-native";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatShort, plainWord } from "../lib/format";
import { EmptyView, Loaded, Pill, Row, Screen, ScreenHeader, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";

export default function UnansweredScreen() {
	const router = useRouter();
	const t = useTheme();
	const tz = useBusinessTz();
	const r = useResource((api) => api.unanswered());
	return (
		<Screen>
			<ScreenHeader title="Unanswered questions" back subtitle="What callers asked that Gandalf couldn't answer" />
			<Loaded r={r}>
				{(d) => (
					<FlatList
						data={d.questions}
						keyExtractor={(q) => q.id}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
						ListEmptyComponent={<EmptyView title="Nothing unanswered" detail="When a caller asks something the business file doesn't say, it shows up here." />}
						ListFooterComponent={
							d.questions.length > 0 ? (
								<View style={{ padding: space.l }}>
									<Txt variant="small" muted>
										To give Gandalf an answer, ask it in Ask ("add our Saturday hours") or set the fact on the computer. It never makes one up.
									</Txt>
								</View>
							) : undefined
						}
						renderItem={({ item: q, index }) => (
							<Row
								divider={index > 0}
								icon="help-circle-outline"
								title={q.label}
								detail={`${plainWord(q.kind)} · asked ${q.count === 1 ? "once" : `${q.count} times`} · last ${formatShort(q.last_at, tz)}`}
								right={q.count > 1 ? <Pill label={`×${q.count}`} tone="accent" /> : null}
								onPress={q.example_call_id ? () => router.push(`/calls/${encodeURIComponent(q.example_call_id!)}` as never) : undefined}
								testID={`unanswered-${q.id}`}
							/>
						)}
					/>
				)}
			</Loaded>
		</Screen>
	);
}
