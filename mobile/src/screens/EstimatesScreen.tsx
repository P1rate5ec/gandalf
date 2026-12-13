import { useRouter } from "expo-router";
import { FlatList, RefreshControl } from "react-native";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatDay, formatMoney, plainWord } from "../lib/format";
import { EmptyView, Loaded, Pill, Row, Screen, ScreenHeader } from "../ui/components";
import { useTheme } from "../ui/theme";
import { statusTone } from "./LeadsScreen";

export default function EstimatesScreen() {
	const router = useRouter();
	const t = useTheme();
	const tz = useBusinessTz();
	const r = useResource((api) => api.estimates());
	return (
		<Screen>
			<ScreenHeader title="Estimates" back />
			<Loaded r={r}>
				{(d) => (
					<FlatList
						data={d.estimates}
						keyExtractor={(e) => e.id}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
						ListEmptyComponent={<EmptyView icon="document-text-outline" title="No estimates yet" />}
						renderItem={({ item: e, index }) => (
							<Row
								divider={index > 0}
								icon="document-text-outline"
								title={`${e.contact ?? "No customer"} · ${formatMoney(e.total)}`}
								detail={[`Estimate ${e.number} v${e.version}`, e.title, e.valid_until ? `good until ${formatDay(e.valid_until, tz)}` : null].filter(Boolean).join(" · ")}
								right={<Pill label={plainWord(e.state)} tone={statusTone(e.state)} />}
								onPress={() => router.push(`/estimates/${encodeURIComponent(e.id)}` as never)}
								testID={`estimate-${e.id}`}
							/>
						)}
					/>
				)}
			</Loaded>
		</Screen>
	);
}
