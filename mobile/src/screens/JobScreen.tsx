import { useLocalSearchParams, useRouter } from "expo-router";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatDay, formatMoney, formatWhen, plainWord, redactCards } from "../lib/format";
import { Card, ErrorView, Icon, LoadingView, Pill, Row, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { radius, space, useTheme } from "../ui/theme";
import { stageTone } from "./JobsScreen";

/** As built, a job note is "<event kind> <ISO time>": shown as "Job started · Fri, Dec 12, 9:00 a.m.". */
export function noteWords(note: string, tz: string): string {
	const m = /^(.*) (\d{4}-\d{2}-\d{2}T[\d:.]+Z)$/.exec(note);
	if (!m) return redactCards(note);
	const kind = m[1]!.trim();
	return `${kind ? kind[0]!.toUpperCase() + kind.slice(1) : "Event"} · ${formatWhen(m[2]!, tz)}`;
}

export default function JobScreen() {
	const { id } = useLocalSearchParams<{ id: string }>();
	const jobId = String(id ?? "");
	const t = useTheme();
	const router = useRouter();
	const tz = useBusinessTz();
	const r = useResource((api) => api.job(jobId), jobId);
	const j = r.data;
	return (
		<Screen>
			<ScreenHeader title={j?.title ?? "Job"} back subtitle={j?.contact ?? undefined} />
			{r.loading ? (
				<LoadingView />
			) : !j ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ paddingBottom: space.xxl }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
				>
					<View style={{ paddingHorizontal: space.l }}>
						<Card>
							<View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
								<Pill label={plainWord(j.stage)} tone={stageTone(j.stage)} />
								<Txt variant="title">{j.value ? formatMoney(j.value) : "Value not set yet"}</Txt>
							</View>
							<Txt muted>{j.address ?? "Address not set yet"}</Txt>
							<Txt muted>{j.next_date ? `Next: ${formatWhen(j.next_date, tz)}` : "No next date"}</Txt>
						</Card>
					</View>

					<SectionTitle>Notes</SectionTitle>
					<View style={{ paddingHorizontal: space.l }}>
						<Card>
							{j.notes.length === 0 ? <Txt muted>No notes yet.</Txt> : j.notes.map((n, i) => <Txt key={`${i}_${n.slice(0, 8)}`}>• {noteWords(n, tz)}</Txt>)}
						</Card>
					</View>

					<SectionTitle>Estimates</SectionTitle>
					<View style={{ paddingHorizontal: space.l }}>
						<Card style={{ padding: 0, gap: 0 }}>
							{j.estimates.length === 0 ? (
								<Txt muted style={{ padding: space.l }}>
									No estimates yet.
								</Txt>
							) : (
								j.estimates.map((e, n) => (
									<Row
										divider={n > 0}
										key={e.id}
										icon="document-text-outline"
										title={`Estimate ${e.number}`}
										detail={formatMoney(e.total)}
										right={<Pill label={plainWord(e.state)} tone={stageTone(e.state)} />}
										onPress={() => router.push(`/estimates/${encodeURIComponent(e.id)}` as never)}
									/>
								))
							)}
						</Card>
					</View>

					<SectionTitle>Invoices</SectionTitle>
					<View style={{ paddingHorizontal: space.l }}>
						<Card style={{ padding: 0, gap: 0 }}>
							{j.invoices.length === 0 ? (
								<Txt muted style={{ padding: space.l }}>
									No invoices yet.
								</Txt>
							) : (
								j.invoices.map((i, n) => (
									<Row
										divider={n > 0}
										key={i.id}
										icon="receipt-outline"
										title={`Invoice ${i.number} · ${formatMoney(i.total)}`}
										detail={i.balance.minor === 0 ? "Paid in full" : `Still owed ${formatMoney(i.balance)}${i.due_at ? ` · due ${formatDay(i.due_at, tz)}` : ""}`}
										right={<Pill label={plainWord(i.state)} tone={stageTone(i.state)} />}
										onPress={() => router.push(`/invoices/${encodeURIComponent(i.id)}` as never)}
									/>
								))
							)}
						</Card>
					</View>

					<SectionTitle>{`Photos (${j.photos.length})`}</SectionTitle>
					<View style={styles.photos}>
						{j.photos.length === 0 ? (
							<Txt muted>No photos yet.</Txt>
						) : (
							j.photos.map((p) => (
								<View key={p.id} style={[styles.photo, { backgroundColor: t.cardAlt, borderColor: t.border }]} accessible accessibilityLabel={`Photo: ${p.caption ?? "no caption"}, ${formatDay(p.at, tz)}`}>
									<Icon name="image-outline" size={30} color={t.muted} />
									<Txt variant="small" numberOfLines={2} style={{ textAlign: "center" }}>
										{p.caption ?? "No caption"}
									</Txt>
									<Txt variant="tiny" muted>
										{formatDay(p.at, tz)}
									</Txt>
								</View>
							))
						)}
					</View>
				</ScrollView>
			)}
		</Screen>
	);
}

const styles = StyleSheet.create({
	photos: { flexDirection: "row", flexWrap: "wrap", gap: space.s, paddingHorizontal: space.l },
	photo: { width: "31.5%", aspectRatio: 1, borderRadius: radius.s, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center", padding: space.s, gap: 4 },
});
