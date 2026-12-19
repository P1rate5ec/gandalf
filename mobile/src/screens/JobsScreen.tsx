import { useRouter } from "expo-router";
import { memo, useCallback } from "react";
import { FlatList, type ListRenderItem, RefreshControl } from "react-native";
import type { JobSummary } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatMoney, formatWhen, plainWord } from "../lib/format";
import { OfflineNote } from "../offline/ui";
import { EmptyView, ErrorView, LoadingView, Pill, Row, Screen, ScreenHeader } from "../ui/components";
import { LIST_TUNING } from "../ui/listPerf";
import { useTheme } from "../ui/theme";

export function stageTone(stage: string): "good" | "accent" | "plain" | "primary" {
	const s = stage.toLowerCase();
	if (s.includes("part")) return "accent";
	if (s.includes("done") || s.includes("complete") || s.includes("paid") || s.includes("accepted") || s.includes("sold")) return "good";
	if (s.includes("wait") || s.includes("overdue") || s.includes("hold")) return "accent";
	if (s.includes("progress") || s.includes("booked") || s.includes("listed") || s.includes("sent") || s.includes("issued") || s.includes("approved"))
		return "primary";
	return "plain";
}

/** One job; renders again only when its own words change (D-172). */
const JobRow = memo(function JobRow({ j, first, tz, onOpen }: { j: JobSummary; first: boolean; tz: string; onOpen: (id: string) => void }) {
	return (
		<Row
			divider={!first}
			icon="hammer-outline"
			title={j.title}
			detail={[j.contact ?? "No customer yet", j.next_date ? `Next: ${formatWhen(j.next_date, tz)}` : null, j.value ? formatMoney(j.value) : null]
				.filter(Boolean)
				.join(" · ")}
			right={<Pill label={plainWord(j.stage)} tone={stageTone(j.stage)} />}
			onPress={() => onOpen(j.id)}
			testID={`job-${j.id}`}
		/>
	);
});

const jobKey = (j: JobSummary) => j.id;

export default function JobsScreen() {
	const router = useRouter();
	const t = useTheme();
	const tz = useBusinessTz();
	const r = useResource(async (api) => (await api.jobs()).jobs);
	const open = useCallback((id: string) => router.push(`/jobs/${encodeURIComponent(id)}` as never), [router]);
	const renderItem = useCallback<ListRenderItem<JobSummary>>(({ item, index }) => <JobRow j={item} first={index === 0} tz={tz} onOpen={open} />, [tz, open]);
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
					keyExtractor={jobKey}
					renderItem={renderItem}
					{...LIST_TUNING}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
					ListEmptyComponent={<EmptyView icon="hammer-outline" title="No jobs yet" />}
				/>
			)}
		</Screen>
	);
}
