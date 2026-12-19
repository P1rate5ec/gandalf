import { useRouter } from "expo-router";
import { memo, useCallback, useState } from "react";
import { FlatList, type ListRenderItem, Pressable, RefreshControl, StyleSheet, View } from "react-native";
import type { NeedsYou, Today } from "../api/types";
import type { Usage } from "../api/usage";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatShort, formatTime, redactCards } from "../lib/format";
import { hrefFor, needHref } from "../lib/links";
import { OfflineNote, QueueBar } from "../offline/ui";
import { Card, ErrorView, Icon, type IconName, LoadingView, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { LIST_TUNING } from "../ui/listPerf";
import { radius, space, TAP, useTheme } from "../ui/theme";
import { HoldToTalk, type TalkState } from "./parts/HoldToTalk";

/** One "needs you" card as the screen shows it. */
export type Need = { id: string; kind: NeedsYou["kind"]; icon: IconName; title: string; detail: string; at: string | null; href: string; urgent?: boolean };

/**
 * The computer's `/today` list (since 2026-12-13 it carries alerts and unanswered caller questions
 * too, each with an id), shown with alerts first. Approvals fold into one card, and so do alerts
 * and unanswered questions when there is more than one; everything else is one card each, in the
 * computer's order.
 */
export function needsOf(d: Today): Need[] {
	const of = (k: NeedsYou["kind"]) => d.needs_you.filter((n) => n.kind === k);
	const alerts = of("alert");
	const approvals = of("approval");
	const unanswered = of("unanswered");
	const out: Need[] = [];
	if (alerts.length === 1) {
		const a = alerts[0]!;
		out.push({ id: a.id, kind: "alert", icon: "alert-circle", title: a.title, detail: a.detail, at: a.at, href: hrefFor(a.link), urgent: true });
	} else if (alerts.length > 1) {
		out.push({
			id: "alerts",
			kind: "alert",
			icon: "alert-circle",
			title: `${alerts.length} urgent alerts`,
			detail: alerts
				.slice(0, 3)
				.map((a) => a.title)
				.join(" · "),
			at: alerts[0]!.at,
			href: "/alerts",
			urgent: true,
		});
	}
	if (approvals.length > 0) {
		out.push({
			id: "approvals",
			kind: "approval",
			icon: "checkmark-circle",
			title: approvals.length === 1 ? "1 waiting for your OK" : `${approvals.length} waiting for your OK`,
			detail: approvals
				.slice(0, 3)
				.map((a) => a.detail || a.title)
				.join(" · "),
			at: null,
			href: "/approve",
		});
	}
	let unansweredShown = false;
	for (const n of d.needs_you) {
		if (n.kind === "approval" || n.kind === "alert") continue;
		if (n.kind === "unanswered") {
			if (unansweredShown) continue;
			unansweredShown = true;
			if (unanswered.length > 1) {
				out.push({
					id: "unanswered",
					kind: "unanswered",
					icon: "help-buoy",
					title: `Callers asked ${unanswered.length} things Gandalf couldn't answer`,
					detail: unanswered
						.slice(0, 3)
						.map((q) => q.title)
						.join(" · "),
					at: n.at,
					href: "/unanswered",
				});
				continue;
			}
		}
		out.push({ id: n.id, kind: n.kind, icon: KIND_ICON[n.kind] ?? "alert-circle", title: n.title, detail: n.detail, at: n.at, href: needHref(n) });
	}
	return out;
}

const KIND_ICON: Record<NeedsYou["kind"], IconName> = {
	approval: "checkmark-circle",
	question: "help-circle",
	callback: "call",
	lead: "person-add",
	estimate: "document-text",
	invoice: "cash",
	task: "list",
	alert: "alert-circle",
	unanswered: "help-buoy",
};

export function AskBar({ onPress, onTap, onHeard }: { onPress: () => void; onTap: () => void; onHeard: (words: string) => void }) {
	const t = useTheme();
	const [talk, setTalk] = useState<{ state: TalkState; seconds: number }>({ state: "idle", seconds: 0 });
	const [problem, setProblem] = useState<string | null>(null);
	return (
		<View style={{ gap: space.s }}>
			<View style={[styles.askBar, { backgroundColor: t.card, borderColor: t.border }]}>
				<Pressable
					onPress={onPress}
					style={styles.askInput}
					accessibilityRole="button"
					accessibilityLabel="Ask Gandalf"
					accessibilityHint="Opens the chat with your assistant"
					testID="ask-bar"
				>
					<Icon name="sparkles-outline" size={20} color={t.muted} />
					<Txt muted>Ask Gandalf…</Txt>
				</Pressable>
				<HoldToTalk
					size="pill"
					testID="ask-mic"
					onTap={onTap}
					onHeard={(words) => {
						setProblem(null);
						onHeard(words);
					}}
					onProblem={setProblem}
					onState={(state, seconds) => {
						if (state !== "idle") setProblem(null);
						setTalk({ state, seconds });
					}}
				/>
			</View>
			{talk.state !== "idle" || problem ? (
				<View
					style={[styles.talkNote, { backgroundColor: talk.state === "recording" ? t.dangerSoft : t.cardAlt }]}
					accessibilityRole="alert"
					testID="today-voice-note"
				>
					<Txt variant="small">
						{talk.state === "recording" ? `Listening… ${talk.seconds}s of 60. Let go to stop.` : talk.state === "hearing" ? "Hearing what you said…" : problem}
					</Txt>
				</View>
			) : null}
		</View>
	);
}

function CountTile({ label, value, onPress }: { label: string; value: number; onPress: () => void }) {
	const t = useTheme();
	return (
		<Pressable
			onPress={onPress}
			accessibilityRole="button"
			accessibilityLabel={`${value} ${label}`}
			style={({ pressed }) => [styles.tile, { backgroundColor: pressed ? t.cardAlt : t.card }]}
		>
			<Txt variant="hero">{String(value)}</Txt>
			<Txt variant="small" muted>
				{label}
			</Txt>
		</Pressable>
	);
}

/**
 * One "needs you" row. The rows sit on one rounded surface; each row draws its own part of it, so the
 * list can be virtualised (D-172: a busy day used to render every row at once on every refetch).
 */
const NeedRow = memo(function NeedRow({ n, first, last, tz, onOpen }: { n: Need; first: boolean; last: boolean; tz: string; onOpen: (href: string) => void }) {
	const t = useTheme();
	return (
		<View style={[styles.needWrap, { backgroundColor: t.card }, first && styles.groupTop, last && styles.groupBottom]}>
			<Pressable
				onPress={() => onOpen(n.href)}
				accessibilityRole="button"
				accessibilityLabel={`${n.title}. ${n.detail}`}
				testID={`needs-${n.id}`}
				style={({ pressed }) => [
					styles.need,
					first && styles.groupTop,
					last && styles.groupBottom,
					{ backgroundColor: pressed ? t.cardAlt : "transparent" },
					!first && { borderTopColor: t.separator, borderTopWidth: StyleSheet.hairlineWidth },
				]}
			>
				<View style={[styles.needIcon, { backgroundColor: n.urgent ? t.dangerSoft : t.primarySoft }]}>
					<Icon name={n.icon} size={18} color={n.urgent ? t.danger : t.accentInk} />
				</View>
				<View style={styles.needText}>
					<Txt variant="heading">{n.title}</Txt>
					<Txt variant="small" muted numberOfLines={2}>
						{redactCards(n.detail)}
					</Txt>
				</View>
				<View style={styles.needSide}>
					<Txt variant="tiny" muted>
						{n.at ? formatShort(n.at, tz) : ""}
					</Txt>
					<Icon name="chevron-forward" size={18} color={t.muted} />
				</View>
			</Pressable>
		</View>
	);
});

const needKey = (n: Need) => n.id;

/** The computer's low-headroom warning, when a call cap is at or over its warning level. */
export function usageWarningOf(u: Pick<Usage, "warning"> | null | undefined): string | null {
	return typeof u?.warning === "string" && u.warning.trim() !== "" ? u.warning : null;
}

/** Above the list: the ask bar, a usage warning when there is one, and the brief. */
const TodayTop = memo(function TodayTop({
	brief,
	count,
	go,
	usageWarning,
}: {
	brief: string;
	count: number;
	go: (href: string) => void;
	usageWarning?: string | null;
}) {
	const t = useTheme();
	return (
		<>
			<View style={{ paddingHorizontal: space.l, gap: space.l }}>
				<AskBar onPress={() => go("/ask")} onTap={() => go("/ask?voice=1")} onHeard={(words) => go(`/ask?heard=${encodeURIComponent(words)}`)} />
				{usageWarning ? (
					<Pressable
						onPress={() => go("/usage")}
						accessibilityRole="button"
						accessibilityLabel={`Close to a call limit. ${usageWarning}`}
						testID="today-usage-warning"
					>
						<Card tone="danger">
							<View style={{ flexDirection: "row", gap: space.s, alignItems: "center" }}>
								<Icon name="speedometer-outline" size={18} color={t.danger} />
								<Txt variant="heading">Close to a call limit</Txt>
							</View>
							<Txt variant="small">{usageWarning}</Txt>
						</Card>
					</Pressable>
				) : null}
				<Card>
					<View style={{ flexDirection: "row", gap: space.s, alignItems: "center" }}>
						<Icon name="newspaper-outline" size={18} color={t.accentInk} />
						<Txt variant="tiny" muted style={{ textTransform: "uppercase" }}>
							Your brief
						</Txt>
					</View>
					<Txt testID="brief">{redactCards(brief)}</Txt>
				</Card>
			</View>
			<SectionTitle>{count > 0 ? `Needs you (${count})` : "Needs you"}</SectionTitle>
			{count === 0 ? (
				<View style={{ paddingHorizontal: space.l }}>
					<Card style={{ padding: 0, gap: 0, overflow: "hidden" }}>
						<Txt muted style={{ padding: space.l }}>
							Nothing needs you right now.
						</Txt>
					</Card>
				</View>
			) : null}
		</>
	);
});

/** Below the list: today's visits (a day's worth) and the counts. */
const TodayBottom = memo(function TodayBottom({
	appointments,
	counts,
	tz,
	go,
}: {
	appointments: Today["appointments"];
	counts: Today["counts"];
	tz: string;
	go: (href: string) => void;
}) {
	const t = useTheme();
	return (
		<>
			<SectionTitle
				right={
					<Pressable onPress={() => go("/appointments")} accessibilityRole="button" hitSlop={10} testID="all-visits">
						<Txt variant="small" style={{ fontWeight: "600" }}>
							All visits
						</Txt>
					</Pressable>
				}
			>
				Today's visits
			</SectionTitle>
			<View style={{ paddingHorizontal: space.l }}>
				<Card style={{ padding: 0, gap: 0 }}>
					{appointments.length === 0 ? (
						<Txt muted style={{ padding: space.l }}>
							No visits booked today.
						</Txt>
					) : (
						appointments.map((a, i) => (
							<View
								key={a.id}
								style={[styles.appt, i > 0 && { borderTopColor: t.separator, borderTopWidth: StyleSheet.hairlineWidth }]}
								accessible
								accessibilityLabel={`${formatTime(a.starts_at, tz)}, ${a.contact}, ${a.what}${a.address ? `, ${a.address}` : ""}`}
							>
								<View style={[styles.apptTime, { backgroundColor: t.primarySoft }]}>
									<Txt variant="heading">{formatTime(a.starts_at, tz)}</Txt>
								</View>
								<View style={{ flex: 1 }}>
									<Txt variant="heading">{a.contact}</Txt>
									<Txt variant="small" muted>
										{a.what}
									</Txt>
									<Txt variant="small" muted>
										{a.address ?? "Address not set yet"}
									</Txt>
								</View>
							</View>
						))
					)}
				</Card>
			</View>

			<SectionTitle>At a glance</SectionTitle>
			<View style={styles.tiles}>
				<CountTile label="Calls today" value={counts.calls_today} onPress={() => go("/calls")} />
				<CountTile label="New leads" value={counts.new_leads} onPress={() => go("/leads")} />
				<CountTile label="Waiting for OK" value={counts.approvals} onPress={() => go("/approve")} />
				<CountTile label="Unpaid invoices" value={counts.unpaid_invoices} onPress={() => go("/invoices")} />
				{typeof counts.alerts === "number" ? <CountTile label="Alerts not seen" value={counts.alerts} onPress={() => go("/alerts")} /> : null}
				{typeof counts.unanswered === "number" ? <CountTile label="Unanswered questions" value={counts.unanswered} onPress={() => go("/unanswered")} /> : null}
			</View>
		</>
	);
});

export default function TodayScreen() {
	const router = useRouter();
	const t = useTheme();
	const tz = useBusinessTz();
	const r = useResource(async (api) => {
		// The low-headroom warning (lane settler, D-184) rides beside Today: a computer without
		// /usage, or one that can't be reached, leaves it out and Today shows as before.
		const [today, usage] = await Promise.all([api.today(), api.usage().catch(() => null)]);
		return { today, needs: needsOf(today), usageWarning: usageWarningOf(usage) };
	});
	const go = useCallback((href: string) => router.push(href as never), [router]);
	const count = r.data?.needs.length ?? 0;
	const renderItem = useCallback<ListRenderItem<Need>>(
		({ item, index }) => <NeedRow n={item} first={index === 0} last={index === count - 1} tz={tz} onOpen={go} />,
		[count, tz, go],
	);

	if (r.loading) {
		return (
			<Screen>
				<ScreenHeader title="Today" back />
				<LoadingView />
			</Screen>
		);
	}
	if (!r.data) {
		return (
			<Screen>
				<ScreenHeader title="Today" back />
				<ErrorView error={r.error} onRetry={r.reload} />
			</Screen>
		);
	}
	const d = r.data.today;
	return (
		<Screen>
			<ScreenHeader title="Today" back subtitle={d.greeting} />
			<OfflineNote data={r.data.today} />
			<QueueBar />
			<FlatList
				data={r.data.needs}
				keyExtractor={needKey}
				renderItem={renderItem}
				{...LIST_TUNING}
				ListHeaderComponent={<TodayTop brief={d.brief} count={count} go={go} usageWarning={r.data.usageWarning} />}
				ListFooterComponent={<TodayBottom appointments={d.appointments} counts={d.counts} tz={tz} go={go} />}
				contentContainerStyle={{ paddingBottom: space.xxl }}
				refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
				testID="today-list"
			/>
		</Screen>
	);
}

const styles = StyleSheet.create({
	askBar: {
		flexDirection: "row",
		alignItems: "center",
		borderRadius: radius.pill,
		borderWidth: StyleSheet.hairlineWidth,
		paddingLeft: space.l,
		paddingRight: 6,
		minHeight: TAP,
	},
	askInput: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.s, minHeight: TAP },
	talkNote: { borderRadius: radius.s, padding: space.m },
	need: { flexDirection: "row", alignItems: "center", gap: space.m, paddingHorizontal: space.l, paddingVertical: space.m, minHeight: TAP + 12 },
	needWrap: { marginHorizontal: space.l, overflow: "hidden" },
	needText: { flex: 1, gap: 2 },
	needSide: { alignItems: "flex-end", gap: 4 },
	groupTop: { borderTopLeftRadius: radius.m, borderTopRightRadius: radius.m },
	groupBottom: { borderBottomLeftRadius: radius.m, borderBottomRightRadius: radius.m },
	needIcon: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center" },
	appt: { flexDirection: "row", gap: space.m, padding: space.l, alignItems: "center" },
	apptTime: { borderRadius: radius.s, paddingHorizontal: space.s, paddingVertical: space.s, minWidth: 92, alignItems: "center" },
	tiles: { flexDirection: "row", flexWrap: "wrap", gap: space.s, paddingHorizontal: space.l },
	tile: { flexBasis: "48%", flexGrow: 1, borderRadius: radius.m, padding: space.l, minHeight: 92, gap: 2 },
});
