import { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Switch, View } from "react-native";
import { type Report, type ReportPeriod, type ReportRow, WEEKDAYS, type WeeklyBrief } from "../api/reviews";
import type { Money } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatMoney, formatWhen, plainWord } from "../lib/format";
import { refusalWords } from "../lib/refusals";
import { useSession } from "../session/SessionContext";
import { Button, Card, Chips, ErrorView, Fact, Field, LoadingView, Notice, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { space, useTheme, webThumb } from "../ui/theme";

/** Fixed words for a lead-notification source (D-187), as the server names them. */
const SOURCE_WORDS: Record<string, string> = {
	homestars: "HomeStars",
	angi: "Angi",
	yelp: "Yelp",
	thumbtack: "Thumbtack",
	houzz: "Houzz",
	google_lsa: "Google Local Services",
	website_form: "Website form",
};

// One measure per chart, one hue: the palette's `chart` (D-171; 3:1 or better against the card in
// both palettes, checked in src/__tests__/palette.test.tsx). The label and the value are always text
// beside the bar, so nothing is told by colour or length alone; the full numbers are in the table below.

export const moneyList = (list: Money[]): string => (list.length === 0 ? "None" : list.map((m) => formatMoney(m)).join(", "));

const pct = (n: number | null): string => (n === null ? "-" : `${n}%`);

/** The currency most rows were paid in, for the paid chart. */
function mainCurrency(rows: ReportRow[]): string | null {
	const seen = new Map<string, number>();
	for (const r of rows) for (const m of r.money.paid) seen.set(m.currency, (seen.get(m.currency) ?? 0) + 1);
	return [...seen.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** The bar's own short label ("7 Jan", "Jan 2030"); the full one is read out. */
export function shortLabel(label: string): string {
	const week = /^Week of \w{3} (.+)$/.exec(label);
	if (week) return week[1]!;
	const month = /^(\w{3})\w* (\d{4})$/.exec(label);
	return month ? `${month[1]} ${month[2]}` : label;
}

type Measure = { title: string; value: (r: ReportRow) => number; shown?: (r: ReportRow) => string };

/** Horizontal bars for one measure, oldest at the top; read out as one sentence. */
export function Bars({
	title,
	caption,
	rows,
	value,
	shown = (r) => String(value(r)),
	testID,
}: Measure & { caption: string; rows: ReportRow[]; testID: string }) {
	const t = useTheme();
	const most = Math.max(1, ...rows.map(value));
	const summary = rows.map((r) => `${r.label}${r.partial ? " so far" : ""}: ${shown(r)}`).join("; ");
	return (
		<Card>
			<Txt variant="heading" accessibilityRole="header">
				{title}
			</Txt>
			<Txt variant="tiny" muted>
				{caption}
			</Txt>
			<View accessible accessibilityRole="image" accessibilityLabel={`${title}. ${summary}`} testID={testID} style={{ gap: space.xs }}>
				{rows.map((r) => {
					const width = `${Math.round((Math.max(0, value(r)) / most) * 100)}%` as const;
					return (
						<View key={r.key} style={styles.barRow}>
							<Txt variant="tiny" muted style={styles.barLabel} numberOfLines={1}>
								{`${shortLabel(r.label)}${r.partial ? " (so far)" : ""}`}
							</Txt>
							<View style={styles.track}>
								<View style={[styles.bar, { width, backgroundColor: t.chart }]} />
							</View>
							<Txt variant="small" style={styles.barValue}>
								{shown(r)}
							</Txt>
						</View>
					);
				})}
			</View>
		</Card>
	);
}

type Data = { report: Report; brief: { settings: WeeklyBrief; preview: string | null } };

/**
 * More > Reports (D-167): calls, leads and where they came from, estimates, money and how fast
 * leads hear back, by week or month in the business's time zone. Counted by the computer; the
 * phone only draws it. Also the weekly brief's day and time.
 */
export default function ReportsScreen() {
	const t = useTheme();
	const tz = useBusinessTz();
	const { api } = useSession();
	const [period, setPeriod] = useState<ReportPeriod>("week");
	const r = useResource<Data>(async (x) => ({ report: await x.reports(period), brief: await x.weeklyBrief() }), period);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);
	const [draft, setDraft] = useState<{ enabled: boolean; weekday: number; at: string } | null>(null);
	const [saving, setSaving] = useState(false);

	const brief = r.data?.brief.settings;
	const shown = draft ?? (brief ? { enabled: brief.enabled, weekday: brief.weekday, at: brief.at } : null);

	const save = async () => {
		if (!shown) return;
		setSaving(true);
		setNotice(null);
		try {
			const res = await api.setWeeklyBrief(shown);
			r.setData((prev) => (prev ? { ...prev, brief: { ...prev.brief, settings: res.settings } } : prev));
			setDraft(null);
			setNotice({ text: `Saved. ${res.settings.when_words}.`, tone: "good" });
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
		} finally {
			setSaving(false);
		}
	};

	const report = r.data?.report;
	const rows = report?.rows ?? [];
	const currency = mainCurrency(rows);
	const paidIn = (row: ReportRow) => row.money.paid.find((m) => m.currency === currency)?.minor ?? 0;
	const measures: (Measure & { key: string })[] = [
		{ key: "answered", title: "Calls answered", value: (x) => x.calls.answered },
		{ key: "missed", title: "Calls missed", value: (x) => x.calls.missed },
		{ key: "leads", title: "New leads", value: (x) => x.leads.total },
		...(currency ? [{ key: "paid", title: `Paid (${currency})`, value: paidIn, shown: (x: ReportRow) => formatMoney({ minor: paidIn(x), currency }) }] : []),
	];

	return (
		<Screen>
			<ScreenHeader title="Reports" back subtitle={report ? `Counted in ${report.timezone}` : "Counted by your computer"} />
			<View style={{ paddingHorizontal: space.l, paddingBottom: space.s }}>
				<Chips
					label="Show by"
					options={[
						{ value: "week", label: "Week" },
						{ value: "month", label: "Month" },
					]}
					value={period}
					onChange={setPeriod}
					testID="reports-period"
				/>
			</View>
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="reports-notice" /> : null}
			{r.loading ? (
				<LoadingView />
			) : !r.data || !report ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ paddingBottom: space.xxl, gap: space.m }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
				>
					<View style={{ paddingHorizontal: space.l, gap: space.m }}>
						<Card>
							<Fact label="Overdue invoices" value={String(report.overdue.count)} strong />
							<Fact label="Overdue amount" value={moneyList(report.overdue.sums)} />
							<Txt variant="tiny" muted>
								{`Demo records are not counted. As of ${formatWhen(report.as_of, tz)}`}
							</Txt>
						</Card>
						{measures.map((m) => (
							<Bars
								key={m.key}
								title={m.title}
								caption={period === "week" ? "Each bar is a week, named by its Monday." : "Each bar is a month."}
								rows={rows}
								value={m.value}
								shown={m.shown}
								testID={`chart-${m.key}`}
							/>
						))}
					</View>
					<SectionTitle>The numbers</SectionTitle>
					<View style={{ paddingHorizontal: space.l, gap: space.m }}>
						{[...rows].reverse().map((row) => (
							<Card key={row.key}>
								<View testID={`report-row-${row.key}`} style={{ gap: space.xs }}>
									<Txt variant="heading" accessibilityRole="header">
										{`${row.label}${row.partial ? " (so far)" : ""}`}
									</Txt>
									<Fact label="Calls answered" value={String(row.calls.answered)} />
									<Fact label="Calls missed" value={String(row.calls.missed)} />
									<Fact label="Leads" value={String(row.leads.total)} />
									<Fact label="From" value={`phone ${row.leads.phone}, website ${row.leads.website}, email ${row.leads.email}, other ${row.leads.other}`} />
									{row.leads.sources && row.leads.sources.length > 0 ? (
										<Fact
											label="By email from"
											value={row.leads.sources.map((x) => `${SOURCE_WORDS[x.source] ?? plainWord(x.source)} ${x.count}`).join(", ")}
										/>
									) : null}
									<Fact label="Got an estimate" value={`${row.leads.estimate_sent} (${pct(row.leads.to_estimate_pct)})`} />
									<Fact label="Became a job" value={`${row.leads.became_job} (${pct(row.leads.to_job_pct)})`} />
									<Fact label="Estimates sent" value={String(row.estimates.sent)} />
									<Fact label="Estimates accepted" value={String(row.estimates.accepted)} />
									<Fact label="Invoiced" value={moneyList(row.money.invoiced)} />
									<Fact label="Paid" value={moneyList(row.money.paid)} />
									<Fact label="Typical first reply" value={row.response.words ?? "-"} />
									{row.response.waiting > 0 ? <Fact label="Leads not answered yet" value={String(row.response.waiting)} /> : null}
								</View>
							</Card>
						))}
					</View>
					<SectionTitle>Weekly brief</SectionTitle>
					<View style={{ paddingHorizontal: space.l }}>
						<Card>
							{shown ? (
								<View style={{ gap: space.m }}>
									<View style={styles.switchRow}>
										<Txt style={{ flex: 1 }}>Send me a weekly brief</Txt>
										<Switch
											value={shown.enabled}
											onValueChange={(v) => setDraft({ ...shown, enabled: v })}
											trackColor={{ true: t.primary, false: t.border }}
											thumbColor={t.thumb}
											{...webThumb(t)}
											accessibilityLabel={`Weekly brief, ${shown.enabled ? "on" : "off"}`}
											testID="brief-switch"
										/>
									</View>
									<Chips
										label="Day"
										options={WEEKDAYS.map((d, i) => ({ value: String(i), label: d.slice(0, 3) }))}
										value={String(shown.weekday)}
										onChange={(v) => setDraft({ ...shown, weekday: Number(v) })}
										testID="brief-day"
									/>
									<Field
										label={`Time (24-hour, ${brief?.timezone ?? "business time"})`}
										value={shown.at}
										onChangeText={(at) => setDraft({ ...shown, at })}
										maxLength={5}
										keyboardType="numbers-and-punctuation"
										testID="brief-time"
									/>
									<Button label="Save" onPress={() => void save()} busy={saving} disabled={draft === null} testID="brief-save" />
									<Txt variant="small" muted testID="brief-when">
										{brief ? `${brief.when_words}.${brief.last_sent_at ? ` Last sent ${formatWhen(brief.last_sent_at, tz)}.` : ""}` : ""}
									</Txt>
									{r.data.brief.preview ? (
										<View style={[styles.preview, { borderColor: t.border, backgroundColor: t.bg }]}>
											<Txt variant="small" muted>
												What it would say now
											</Txt>
											<Txt testID="brief-preview">{r.data.brief.preview}</Txt>
										</View>
									) : null}
								</View>
							) : null}
						</Card>
					</View>
				</ScrollView>
			)}
		</Screen>
	);
}

const styles = StyleSheet.create({
	barRow: { flexDirection: "row", alignItems: "center", gap: space.s, minHeight: 24 },
	barLabel: { width: 118 },
	track: { flex: 1, height: 12 },
	bar: { height: 12, minWidth: 2, borderTopRightRadius: 4, borderBottomRightRadius: 4 },
	barValue: { minWidth: 56, textAlign: "right", fontVariant: ["tabular-nums"] },
	switchRow: { flexDirection: "row", alignItems: "center", gap: space.m },
	preview: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, padding: space.m, gap: space.xs },
});
