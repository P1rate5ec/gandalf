import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import type { NeedsYou, Today } from "../api/types";
import { useResource } from "../hooks/useResource";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { formatShort, formatTime, redactCards } from "../lib/format";
import { hrefFor, needHref } from "../lib/links";
import { Card, ErrorView, Icon, type IconName, LoadingView, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { radius, space, TAP, useTheme } from "../ui/theme";
import { HoldToTalk, type TalkState } from "./parts/HoldToTalk";
import { OfflineNote, QueueBar } from "../offline/ui";

/** One "needs you" card as the screen shows it. */
export type Need = { id: string; icon: IconName; title: string; detail: string; at: string | null; href: string; urgent?: boolean };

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
		out.push({ id: a.id, icon: "alert-circle", title: a.title, detail: a.detail, at: a.at, href: hrefFor(a.link), urgent: true });
	} else if (alerts.length > 1) {
		out.push({ id: "alerts", icon: "alert-circle", title: `${alerts.length} urgent alerts`, detail: alerts.slice(0, 3).map((a) => a.title).join(" · "), at: alerts[0]!.at, href: "/alerts", urgent: true });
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
	let unansweredShown = false;
	for (const n of d.needs_you) {
		if (n.kind === "approval" || n.kind === "alert") continue;
		if (n.kind === "unanswered") {
			if (unansweredShown) continue;
			unansweredShown = true;
			if (unanswered.length > 1) {
				out.push({ id: "unanswered", icon: "help-buoy", title: `Callers asked ${unanswered.length} things Gandalf couldn't answer`, detail: unanswered.slice(0, 3).map((q) => q.title).join(" · "), at: n.at, href: "/unanswered" });
				continue;
			}
		}
		out.push({ id: n.id, icon: KIND_ICON[n.kind] ?? "alert-circle", title: n.title, detail: n.detail, at: n.at, href: needHref(n) });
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
					<Icon name="sparkles" size={20} color={t.primary} />
					<Txt muted>Ask Gandalf…</Txt>
				</Pressable>
				<HoldToTalk
					size="bar"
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
				<View style={[styles.talkNote, { backgroundColor: talk.state === "recording" ? t.dangerSoft : t.cardAlt }]} accessibilityRole="alert" testID="today-voice-note">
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
		const today = await api.today();
		return { today, needs: needsOf(today) };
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
			<OfflineNote data={r.data.today} />
			<QueueBar />
			<ScrollView
				contentContainerStyle={{ paddingBottom: space.xxl }}
				refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
			>
				<View style={{ paddingHorizontal: space.l, gap: space.l }}>
					<AskBar onPress={() => go("/ask")} onTap={() => go("/ask?voice=1")} onHeard={(words) => go(`/ask?heard=${encodeURIComponent(words)}`)} />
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
					{typeof d.counts.alerts === "number" ? <CountTile label="Alerts not seen" value={d.counts.alerts} onPress={() => go("/alerts")} /> : null}
					{typeof d.counts.unanswered === "number" ? <CountTile label="Unanswered questions" value={d.counts.unanswered} onPress={() => go("/unanswered")} /> : null}
				</View>
			</ScrollView>
		</Screen>
	);
}

const styles = StyleSheet.create({
	askBar: { flexDirection: "row", alignItems: "center", borderRadius: radius.pill, borderWidth: 1.5, paddingLeft: space.l, paddingRight: 5, minHeight: TAP + 6 },
	askInput: { flex: 1, flexDirection: "row", alignItems: "center", gap: space.s, minHeight: TAP },
	talkNote: { borderRadius: radius.s, padding: space.m },
	need: { flexDirection: "row", alignItems: "center", gap: space.m, padding: space.m, borderRadius: radius.m, borderWidth: StyleSheet.hairlineWidth, borderLeftWidth: 5, minHeight: TAP + 16 },
	needIcon: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center" },
	appt: { flexDirection: "row", gap: space.m, padding: space.l, alignItems: "center" },
	apptTime: { borderRadius: radius.s, paddingHorizontal: space.s, paddingVertical: space.s, minWidth: 92, alignItems: "center" },
	tiles: { flexDirection: "row", flexWrap: "wrap", gap: space.s, paddingHorizontal: space.l },
	tile: { flexBasis: "48%", flexGrow: 1, borderRadius: radius.m, borderWidth: StyleSheet.hairlineWidth, padding: space.l, minHeight: 92, gap: 2 },
});
