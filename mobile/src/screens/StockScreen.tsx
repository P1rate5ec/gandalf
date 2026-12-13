import { useRouter } from "expo-router";
import { FlatList, RefreshControl, View } from "react-native";
import { useResource } from "../hooks/useResource";
import { formatMoney, plainWord } from "../lib/format";
import { Button, EmptyView, Loaded, Pill, Row, Screen, ScreenHeader } from "../ui/components";
import { space, useTheme } from "../ui/theme";
import { stageTone } from "./JobsScreen";

export default function StockScreen() {
	const t = useTheme();
	const router = useRouter();
	const r = useResource(async (api) => {
		const [stock, requests] = await Promise.all([api.stock(), api.stockRequests().catch(() => null)]);
		return { items: stock.items, waiting: requests?.requests.length ?? null };
	});
	return (
		<Screen>
			<ScreenHeader title="Stock" back subtitle="Items you're reselling" />
			<View style={{ flexDirection: "row", gap: space.s, paddingHorizontal: space.l, paddingBottom: space.s }}>
				<Button label="Add by photo" icon="camera" onPress={() => router.push("/stock/intake" as never)} style={{ flex: 1 }} testID="stock-add" />
				<Button
					label={r.data?.waiting ? `Buyers (${r.data.waiting})` : "Buyers"}
					kind={r.data?.waiting ? "primary" : "secondary"}
					icon="people-outline"
					onPress={() => router.push("/stock/requests" as never)}
					style={{ flex: 1 }}
					testID="stock-requests"
				/>
			</View>
			<Loaded r={r}>
				{(d) => (
					<FlatList
						data={d.items}
						keyExtractor={(s) => s.id}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
						ListEmptyComponent={<EmptyView icon="cube-outline" title="No stock yet" detail="Take a photo of an item to add it." />}
						renderItem={({ item: s, index }) => (
							<Row
								divider={index > 0}
								icon="cube-outline"
								title={s.title}
								detail={`${s.asking ? `Asking ${formatMoney(s.asking)}` : "No asking price yet"} · ${s.offers === 0 ? "no offers" : s.offers === 1 ? "1 offer" : `${s.offers} offers`}`}
								right={<Pill label={plainWord(s.state)} tone={stageTone(s.state)} />}
								onPress={() => router.push(`/stock/${encodeURIComponent(s.id)}` as never)}
								testID={`stock-${s.id}`}
							/>
						)}
					/>
				)}
			</Loaded>
		</Screen>
	);
}
