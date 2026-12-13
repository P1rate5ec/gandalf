import { useRouter } from "expo-router";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import type { NeedsYou, OwnerAlert, Today, UnansweredQuestion } from "../api/types";
import { useResource } from "../hooks/useResource";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { formatShort, formatTime, redactCards } from "../lib/format";
import { needHref } from "../lib/links";
import { Card, ErrorView, Icon, type IconName, LoadingView, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { radius, space, TAP, useTheme } from "../ui/theme";

/** One "needs you" card as the screen shows it: the computer's, merged with alerts and questions. */
export type Need = { id: string; icon: IconName; title: string; detail: string; at: string | null; href: string; urgent?: boolean };

/**
 * The computer's list (as built: one card per approval, then questions, tasks, overdue invoices),
 * with approvals folded into one card, plus what v2 adds that `/today` doesn't carry yet: alerts not
 * yet seen and questions callers asked that Gandalf couldn't answer.
 */
export function needsOf(d: Today, alerts: OwnerAlert[] | null, unanswered: UnansweredQuestion[] | null): Need[] {
	const approvals = d.needs_you.filter((n) => n.kind === "approval");
	const out: Need[] = [];
	const open = (alerts ?? []).filter((a) => a.acknowledged_at === null);
	if (open.length > 0) {
		out.push({ id: "alerts", icon: "alert-circle", title: open.length === 1 ? "Urgent call alert" : `${open.length} urgent call alerts`, detail: "Tap to see the call and mark it seen.", at: open[0]!.at, href: "/alerts", urgent: true });
	}
	if (approvals.length > 0) {
		out.push({
			id: "approvals",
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
	for (const n of d.needs_you) {
		if (n.kind === "approval") continue;
		out.push({ id: n.id, icon: KIND_ICON[n.kind] ?? "alert-circle", title: n.title, detail: n.detail, at: n.at, href: needHref(n) });
	}
	if (unanswered && unanswered.length > 0) {
		const asked = unanswered.reduce((x, q) => x + q.count, 0);
		out.push({ id: "unanswered", icon: "help-buoy", title: `Callers asked ${unanswered.length === 1 ? "1 thing" : `${unanswered.length} things`} Gandalf couldn't answer`, detail: `${unanswered[0]!.label}${asked > 1 ? ` (asked ${asked} times in all)` : ""}`, at: unanswered[0]!.last_at, href: "/unanswered" });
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
};

export function AskBar({ onPress, onMic }: { onPress: () => void; onMic: () => void }) {
	const t = useTheme();
	return (
		<View style={[styles.askBar, { backgroundColor: t.card, borderColor: t.border }]}>
			<Pressable
				onPress={onPress}
				style={styles.askInput}
				accessibilityRole="button"
				accessibilityLabel="Ask Gandalf"
				accessibilityHint="Opens the chat with your assistant"
				testID="ask-bar"
			>
				<Icon name="sparkles" size={20} color={t.primary} />
				<Txt muted>Ask Gandalf…</Txt>
			</Pressable>
			<Pressable
				onPress={onMic}
				style={[styles.mic, { backgroundColor: t.primary }]}
				accessibilityRole="button"
				accessibilityLabel="Talk to Gandalf"
				testID="ask-mic"
			>
				<Icon name="mic" size={24} color={t.onPrimary} />
			</Pressable>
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
			style={({ pressed }) => [styles.tile, { backgroundColor: pressed ? t.cardAlt : t.card, borderColor: t.border }]}
		>
			<Txt variant="hero" color={t.primary}>
				{String(value)}
			</Txt>
			<Txt variant="small" muted>
				{label}
			</Txt>
		</Pressable>
	);
}

export default function TodayScreen() {
	const router = useRouter();
	const t = useTheme();
	const tz = useBusinessTz();
	const r = useResource(async (api) => {
		const [today, alerts, unanswered] = await Promise.all([api.today(), api.alerts().catch(() => null), api.unanswered().catch(() => null)]);
		return { today, needs: needsOf(today, alerts?.alerts ?? null, unanswered?.questions ?? null) };
	});
	const go = (href: string) => router.push(href as never);

	if (r.loading) {
		return (
			<Screen>
				<ScreenHeader title="Today" />
				<LoadingView />
			</Screen>
		);
	}
	if (!r.data) {
		return (
			<Screen>
				<ScreenHeader title="Today" />
				<ErrorView error={r.error} onRetry={r.reload} />
			</Screen>
		);
	}
	const d = r.data.today;
	const needs = r.data.needs;
	return (
		<Screen>
			<ScreenHeader title={d.greeting} />
			<ScrollView
				contentContainerStyle={{ paddingBottom: space.xxl }}
				refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
			>
				<View style={{ paddingHorizontal: space.l, gap: space.l }}>
					<AskBar onPress={() => go("/ask")} onMic={() => go("/ask?voice=1")} />
					<Card>
						<View style={{ flexDirection: "row", gap: space.s, alignItems: "center" }}>
							<Icon name="newspaper-outline" size={18} color={t.primary} />
							<Txt variant="tiny" color={t.primary} style={{ textTransform: "uppercase" }}>
								Your brief
							</Txt>
						</View>
						<Txt testID="brief">{redactCards(d.brief)}</Txt>
					</Card>
				</View>

				<SectionTitle>{needs.length > 0 ? `Needs you (${needs.length})` : "Needs you"}</SectionTitle>
				<View style={{ paddingHorizontal: space.l, gap: space.s }}>
					{needs.length === 0 ? (
						<Card>
							<Txt muted>Nothing needs you right now.</Txt>
						</Card>
					) : (
						needs.map((n) => (
							<Pressable
								key={n.id}
								onPress={() => go(n.href)}
								accessibilityRole="button"
								accessibilityLabel={`${n.title}. ${n.detail}`}
								testID={`needs-${n.id}`}
								style={({ pressed }) => [
									styles.need,
									{ backgroundColor: pressed ? t.cardAlt : t.card, borderColor: t.border, borderLeftColor: n.urgent ? t.danger : t.accent },
								]}
							>
								<View style={[styles.needIcon, { backgroundColor: n.urgent ? t.dangerSoft : t.accentSoft }]}>
									<Icon name={n.icon} size={22} color={n.urgent ? t.danger : t.scheme === "dark" ? t.accent : "#7A5300"} />
								</View>
								<View style={{ flex: 1, gap: 2 }}>
									<Txt variant="heading">{n.title}</Txt>
									<Txt variant="small" muted numberOfLines={2}>
										{redactCards(n.detail)}
									</Txt>
								</View>
								<View style={{ alignItems: "flex-end", gap: 4 }}>
									<Txt variant="tiny" muted>
										{n.at ? formatShort(n.at, tz) : ""}
									</Txt>
									<Icon name="chevron-forward" size={20} color={t.muted} />
								</View>
							</Pressable>
						))
					)}
				</View>

				<SectionTitle right={<Pressable onPress={() => go("/appointments")} accessibilityRole="button" hitSlop={10} testID="all-visits"><Txt variant="small" color={t.primary} style={{ fontWeight: "700" }}>All visits</Txt></Pressable>}>Today's visits</SectionTitle>
				<View style={{ paddingHorizontal: space.l }}>
					<Card style={{ padding: 0, gap: 0 }}>
						{d.appointments.length === 0 ? (
							<Txt muted style={{ padding: space.l }}>
								No visits booked today.
							</Txt>
						) : (
							d.appointments.map((a, i) => (
								<View
									key={a.id}
									style={[styles.appt, i > 0 && { borderTopColor: t.border, borderTopWidth: StyleSheet.hairlineWidth }]}
									accessible
									accessibilityLabel={`${formatTime(a.starts_at, tz)}, ${a.contact}, ${a.what}${a.address ? `, ${a.address}` : ""}`}
								>
									<View style={[styles.apptTime, { backgroundColor: t.primarySoft }]}>
										<Txt variant="heading" color={t.primary}>
											{formatTime(a.starts_at, tz)}
										</Txt>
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
					<CountTile label="Calls today" value={d.counts.calls_today} onPress={() => go("/calls")} />
					<CountTile label="New leads" value={d.counts.new_leads} onPress={() => go("/leads")} />
					<CountTile label="Waiting for OK" value={d.counts.approvals} onPress={() => go("/approve")} />
					<CountTile label="Unpaid invoices" value={d.counts.unpaid_invoices} onPress={() => go("/invoices")} />
				</View>
			</ScrollView>
		</Screen>
	);
}

const styles = StyleSheet.create({
	askBar: { flexDirection: "row", alignItems: "center", borderRadius: radius.pill, borderWidth: 1.5, paddingLeft: space.l, paddingRight: 5, minHeight: TAP + 6 },
	askInput: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.s, minHeight: TAP },
	mic: { width: TAP - 6, height: TAP - 6, borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
	need: { flexDirection: "row", alignItems: "center", gap: space.m, padding: space.m, borderRadius: radius.m, borderWidth: StyleSheet.hairlineWidth, borderLeftWidth: 5, minHeight: TAP + 16 },
	needIcon: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center" },
	appt: { flexDirection: "row", gap: space.m, padding: space.l, alignItems: "center" },
	apptTime: { borderRadius: radius.s, paddingHorizontal: space.s, paddingVertical: space.s, minWidth: 92, alignItems: "center" },
	tiles: { flexDirection: "row", flexWrap: "wrap", gap: space.s, paddingHorizontal: space.l },
	tile: { flexBasis: "48%", flexGrow: 1, borderRadius: radius.m, borderWidth: StyleSheet.hairlineWidth, padding: space.l, minHeight: 92, gap: 2 },
});
