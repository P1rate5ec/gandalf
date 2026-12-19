import { useRouter } from "expo-router";
import { FlatList, RefreshControl } from "react-native";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatShort, plainWord, redactCards } from "../lib/format";
import { EmptyView, Loaded, Pill, Row, Screen, ScreenHeader } from "../ui/components";
import { useTheme } from "../ui/theme";

export function statusTone(status: string): "good" | "accent" | "plain" | "primary" | "danger" {
	const s = status.toLowerCase();
	if (["won", "done", "completed", "paid", "accepted", "closed", "acknowledged"].some((w) => s.includes(w))) return "good";
	if (["new", "open", "waiting", "awaiting", "pending", "hold", "queued", "draft"].some((w) => s.includes(w))) return "accent";
	if (["lost", "declined", "void", "no_show", "failed", "cancel"].some((w) => s.includes(w))) return "danger";
	if (["progress", "booked", "sent", "contacted", "issued", "listed", "approved"].some((w) => s.includes(w))) return "primary";
	return "plain";
}

export default function LeadsScreen() {
	const router = useRouter();
	const t = useTheme();
	const tz = useBusinessTz();
	const r = useResource((api) => api.leads());
	return (
		<Screen>
			<ScreenHeader title="Leads" back subtitle="People who asked for work or a product" />
			<Loaded r={r}>
				{(d) => (
					<FlatList
						data={d.leads}
						keyExtractor={(l) => l.id}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
						ListEmptyComponent={<EmptyView icon="person-add-outline" title="No leads yet" />}
						renderItem={({ item: l, index }) => (
							<Row
								divider={index > 0}
								icon="person-add-outline"
								title={[l.contact ?? "No name given", l.job_type].filter(Boolean).join(": ")}
								detail={[
									formatShort(l.created_at, tz),
									l.source_words ? `From ${l.source_words}` : null,
									l.where,
									l.when,
									l.budget,
									l.details ? redactCards(l.details) : null,
									l.verified ? null : "not read back",
								]
									.filter(Boolean)
									.join(" · ")}
								right={<Pill label={plainWord(l.status)} tone={statusTone(l.status)} />}
								onPress={l.call_id ? () => router.push(`/calls/${encodeURIComponent(l.call_id!)}` as never) : undefined}
								testID={`lead-${l.id}`}
							/>
						)}
					/>
				)}
			</Loaded>
		</Screen>
	);
}
