import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import type { CapUse, Usage } from "../api/usage";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatMoney, formatWhen } from "../lib/format";
import { Card, Fact, Loaded, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";

// More > Usage (lane settler, D-184): this month's calls, messages and the assistant's model use,
// and how close each call cap is over the last 24 hours. Every figure is the computer's count; a
// figure the computer does not record is said to be not measured, never shown as zero.

const whole = (n: number) => n.toLocaleString("en-US");

/** One cap: its words, and a bar whose length repeats the words (never the only telling). */
export function CapRow({ c }: { c: CapUse }) {
	const t = useTheme();
	const width = `${Math.min(100, Math.max(0, c.pct))}%` as const;
	return (
		<View
			accessible
			accessibilityLabel={`${c.label}: ${c.used} of ${c.limit}, ${c.pct} percent${c.warn ? ", close to the limit" : ""}`}
			testID={`usage-cap-${c.key}`}
			style={{ gap: space.xs }}
		>
			<View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.m }}>
				<Txt>{c.label}</Txt>
				<Txt style={c.warn ? { color: t.danger, fontWeight: "600" } : undefined}>{`${c.used} of ${c.limit} (${c.pct}%)`}</Txt>
			</View>
			<View style={[styles.track, { backgroundColor: t.cardAlt }]}>
				<View style={[styles.bar, { width, backgroundColor: c.warn ? t.danger : t.chart }]} />
			</View>
		</View>
	);
}

export function spendWords(u: Usage): string {
	return u.model.spend === null ? "Not measured yet" : formatMoney(u.model.spend);
}

export default function UsageScreen() {
	const t = useTheme();
	const tz = useBusinessTz();
	const r = useResource((api) => api.usage());
	return (
		<Screen>
			<ScreenHeader title="Usage" back subtitle="This month, counted by your computer" />
			<Loaded r={r}>
				{(u) => (
					<ScrollView
						contentContainerStyle={{ paddingBottom: space.xxl }}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
					>
						{u.warning ? (
							<View style={{ paddingHorizontal: space.l, paddingTop: space.l }}>
								<Card tone="danger">
									<Txt testID="usage-warning">{u.warning}</Txt>
								</Card>
							</View>
						) : null}
						<SectionTitle>{`This month (${u.month.key})`}</SectionTitle>
						<View style={{ paddingHorizontal: space.l }}>
							<Card>
								<Fact label="Calls handled" value={whole(u.calls.handled)} strong />
								{u.calls.simulated > 0 ? <Fact label="Practice calls" value={whole(u.calls.simulated)} /> : null}
								<Fact label="Website chats" value={whole(u.calls.web_chats)} />
								<Fact label="Messages sent" value={whole(u.messages_sent)} strong />
							</Card>
						</View>
						<SectionTitle>Model use this month</SectionTitle>
						<View style={{ paddingHorizontal: space.l }}>
							<Card>
								<Fact label="Model spend" value={spendWords(u)} strong />
								<Fact label="Your assistant: turns" value={whole(u.model.assistant.turns)} />
								<Fact label="Your assistant: tokens in" value={whole(u.model.assistant.input_tokens)} />
								<Fact label="Your assistant: tokens out" value={whole(u.model.assistant.output_tokens)} />
								<Fact label="Receptionist: tokens" value={u.model.receptionist_tokens === null ? "Not measured yet" : whole(u.model.receptionist_tokens)} />
								{u.model.spend === null ? (
									<Txt variant="tiny" muted testID="usage-spend-note">
										No model price is set on your computer, and calls don't record their tokens yet, so spend in money isn't shown. The call limits below are
										what holds spending down.
									</Txt>
								) : null}
							</Card>
						</View>
						<SectionTitle>Call limits, last 24 hours</SectionTitle>
						<View style={{ paddingHorizontal: space.l }}>
							<Card>
								{u.caps.map((c) => (
									<CapRow key={c.key} c={c} />
								))}
								<Txt
									variant="tiny"
									muted
								>{`Today warns you at ${u.warn_at_pct}% of a limit. A call over a limit is answered by fixed lines that take a message for a callback, without the assistant. Limits are set on the computer.`}</Txt>
							</Card>
						</View>
						<Txt variant="tiny" muted style={{ paddingHorizontal: space.l, paddingTop: space.m }}>{`As of ${formatWhen(u.as_of, tz)}`}</Txt>
					</ScrollView>
				)}
			</Loaded>
		</Screen>
	);
}

const styles = StyleSheet.create({
	track: { height: 8, borderRadius: 4, overflow: "hidden" },
	bar: { height: 8, minWidth: 2, borderRadius: 4 },
});
