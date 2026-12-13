import { useRouter } from "expo-router";
import { FlatList, RefreshControl } from "react-native";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatMoney, formatWhen, plainWord } from "../lib/format";
import { EmptyView, ErrorView, LoadingView, Pill, Row, Screen, ScreenHeader } from "../ui/components";
import { useTheme } from "../ui/theme";
import { OfflineNote } from "../offline/ui";

export function stageTone(stage: string): "good" | "accent" | "plain" | "primary" {
	const s = stage.toLowerCase();
	if (s.includes("part")) return "accent";
	if (s.includes("done") || s.includes("complete") || s.includes("paid") || s.includes("accepted") || s.includes("sold")) return "good";
	if (s.includes("wait") || s.includes("overdue") || s.includes("hold")) return "accent";
	if (s.includes("progress") || s.includes("booked") || s.includes("listed") || s.includes("sent") || s.includes("issued") || s.includes("approved")) return "primary";
	return "plain";
}

export default function JobsScreen() {
	const router = useRouter();
	const t = useTheme();
	const tz = useBusinessTz();
	const r = useResource(async (api) => (await api.jobs()).jobs);
	return (
		<Screen>
			<ScreenHeader title="Jobs" back />
			<OfflineNote data={r.data} />
			{r.loading ? (
				<LoadingView />
			) : !r.data ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<FlatList
					data={r.data}
					keyExtractor={(j) => j.id}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
					ListEmptyComponent={<EmptyView icon="hammer-outline" title="No jobs yet" />}
					renderItem={({ item: j, index }) => (
						<Row
							divider={index > 0}
							icon="hammer-outline"
							title={j.title}
							detail={[j.contact ?? "No customer yet", j.next_date ? `Next: ${formatWhen(j.next_date, tz)}` : null, j.value ? formatMoney(j.value) : null]
								.filter(Boolean)
								.join(" · ")}
							right={<Pill label={plainWord(j.stage)} tone={stageTone(j.stage)} />}
							onPress={() => router.push(`/jobs/${encodeURIComponent(j.id)}` as never)}
							testID={`job-${j.id}`}
						/>
					)}
				/>
			)}
		</Screen>
	);
}
