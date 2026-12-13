import { useRouter } from "expo-router";
import { FlatList, RefreshControl, View } from "react-native";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatDay, formatMoney, plainWord } from "../lib/format";
import { EmptyView, Loaded, Pill, Row, Screen, ScreenHeader } from "../ui/components";
import { useTheme } from "../ui/theme";
import { statusTone } from "./LeadsScreen";

export default function InvoicesScreen() {
	const router = useRouter();
	const t = useTheme();
	const tz = useBusinessTz();
	const r = useResource((api) => api.invoices());
	return (
		<Screen>
			<ScreenHeader title="Invoices" back />
			<Loaded r={r}>
				{(d) => (
					<FlatList
						data={d.invoices}
						keyExtractor={(i) => i.id}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
						ListEmptyComponent={<EmptyView icon="receipt-outline" title="No invoices yet" />}
						renderItem={({ item: i, index }) => (
							<Row
								divider={index > 0}
								icon="receipt-outline"
								iconColor={i.overdue ? t.danger : undefined}
								title={`${i.contact ?? "No customer"} · ${formatMoney(i.total)}`}
								detail={[
									`Invoice ${i.number}`,
									i.balance.minor > 0 && i.state !== "draft" && i.state !== "void" ? `${formatMoney(i.balance)} owed` : null,
									i.due_at && i.state !== "paid" && i.state !== "void" ? `${i.overdue ? "was due" : "due"} ${formatDay(i.due_at, tz)}` : null,
								]
									.filter(Boolean)
									.join(" · ")}
								right={
									<View style={{ gap: 4, alignItems: "flex-end" }}>
										<Pill label={i.overdue ? "Late" : plainWord(i.state)} tone={i.overdue ? "danger" : statusTone(i.state)} />
										{i.disputed ? <Pill label="Disputed" tone="accent" /> : null}
									</View>
								}
								onPress={() => router.push(`/invoices/${encodeURIComponent(i.id)}` as never)}
								testID={`invoice-${i.id}`}
							/>
						)}
					/>
				)}
			</Loaded>
		</Screen>
	);
}
