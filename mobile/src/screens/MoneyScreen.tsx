import { useRouter } from "expo-router";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import type { Money } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatDay, formatMoney } from "../lib/format";
import { Button, Card, EmptyView, ErrorView, LoadingView, Pill, Row, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { radius, space, useTheme } from "../ui/theme";

/** As built, a sum the office cannot total is null: "Not known", never a guess. */
const money = (m: Money | null) => formatMoney(m, undefined, "Not known");

function Tile({ label, value, tone }: { label: string; value: Money | null; tone?: "danger" | "good" }) {
	const t = useTheme();
	const color = tone === "danger" ? t.danger : tone === "good" ? t.good : t.text;
	return (
		<View style={[styles.tile, { backgroundColor: t.card, borderColor: t.border }]} accessible accessibilityLabel={`${label}: ${money(value)}`}>
			<Txt variant="small" muted>
				{label}
			</Txt>
			<Txt variant="title" color={color} adjustsFontSizeToFit numberOfLines={1}>
				{money(value)}
			</Txt>
		</View>
	);
}

export default function MoneyScreen() {
	const t = useTheme();
	const router = useRouter();
	const tz = useBusinessTz();
	const r = useResource((api) => api.money());
	const m = r.data;
	return (
		<Screen>
			<ScreenHeader title="Money" back />
			{r.loading ? (
				<LoadingView />
			) : !m ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ paddingBottom: space.xxl }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
				>
					<View style={{ paddingHorizontal: space.l, gap: space.s }}>
						<View style={[styles.hero, { backgroundColor: t.primary }]} accessible accessibilityLabel={`Owed to you: ${money(m.owed_to_you)}`}>
							<Txt variant="small" color={t.onPrimary}>
								Owed to you
							</Txt>
							<Txt variant="hero" color={t.onPrimary} testID="owed">
								{money(m.owed_to_you)}
							</Txt>
						</View>
						<View style={{ flexDirection: "row", gap: space.s }}>
							<Tile label="Late" value={m.overdue} tone={m.overdue && m.overdue.minor > 0 ? "danger" : undefined} />
							<Tile label="Paid this month" value={m.paid_this_month} tone="good" />
						</View>
					</View>
					<View style={{ paddingHorizontal: space.l, paddingTop: space.l, flexDirection: "row", gap: space.s }}>
						<Button label="All invoices" kind="secondary" icon="receipt-outline" onPress={() => router.push("/invoices" as never)} style={{ flex: 1 }} testID="money-invoices" />
						<Button label="Estimates" kind="secondary" icon="document-text-outline" onPress={() => router.push("/estimates" as never)} style={{ flex: 1 }} testID="money-estimates" />
					</View>
					<SectionTitle>Unpaid invoices</SectionTitle>
					<View style={{ paddingHorizontal: space.l }}>
						<Card style={{ padding: 0, gap: 0 }}>
							{m.invoices.length === 0 ? (
								<EmptyView title="Nothing unpaid" detail="Every invoice is paid." />
							) : (
								m.invoices.map((i, n) => (
									<Row
										divider={n > 0}
										key={i.id}
										icon="receipt-outline"
										iconColor={i.overdue ? t.danger : undefined}
										title={`${i.contact ?? "No customer named"} · ${formatMoney(i.balance)}`}
										detail={`Invoice ${i.number} · ${i.due_at ? `${i.overdue ? "was due" : "due"} ${formatDay(i.due_at, tz)}` : "no due date"}`}
										right={i.overdue ? <Pill label="Late" tone="danger" /> : null}
										onPress={() => router.push(`/invoices/${encodeURIComponent(i.id)}` as never)}
										testID={`invoice-${i.id}`}
									/>
								))
							)}
						</Card>
					</View>
				</ScrollView>
			)}
		</Screen>
	);
}

const styles = StyleSheet.create({
	hero: { borderRadius: radius.l, padding: space.xl, gap: 2 },
	tile: { flex: 1, borderRadius: radius.m, borderWidth: StyleSheet.hairlineWidth, padding: space.l, gap: 2 },
});
