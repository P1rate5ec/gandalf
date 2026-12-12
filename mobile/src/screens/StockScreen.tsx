import { FlatList, RefreshControl } from "react-native";
import { useResource } from "../hooks/useResource";
import { formatMoney } from "../lib/format";
import { EmptyView, ErrorView, LoadingView, Pill, Row, Screen, ScreenHeader } from "../ui/components";
import { useTheme } from "../ui/theme";
import { stageTone } from "./JobsScreen";

export default function StockScreen() {
	const t = useTheme();
	const r = useResource(async (api) => (await api.stock()).items);
	return (
		<Screen>
			<ScreenHeader title="Stock" back subtitle="Items you're reselling" />
			{r.loading ? (
				<LoadingView />
			) : !r.data ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<FlatList
					data={r.data}
					keyExtractor={(s) => s.id}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
					ListEmptyComponent={<EmptyView icon="cube-outline" title="No stock yet" />}
					renderItem={({ item: s, index }) => (
						<Row
							divider={index > 0}
							icon="cube-outline"
							title={s.title}
							detail={`${s.asking ? `Asking ${formatMoney(s.asking)}` : "No asking price yet"} · ${s.offers === 0 ? "no offers" : s.offers === 1 ? "1 offer" : `${s.offers} offers`}`}
							right={<Pill label={s.state} tone={stageTone(s.state)} />}
						/>
					)}
				/>
			)}
		</Screen>
	);
}
