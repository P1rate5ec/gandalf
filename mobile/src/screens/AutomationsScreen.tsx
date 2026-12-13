import { useState } from "react";
import { Platform, RefreshControl, ScrollView, StyleSheet, Switch, View } from "react-native";
import type { Automation } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatWhen } from "../lib/format";
import { useSession } from "../session/SessionContext";
import { refusalWords } from "../lib/refusals";
import { Button, Card, ErrorView, LoadingView, Notice, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { space, TAP, useTheme } from "../ui/theme";

// react-native-web colours the "on" thumb itself; keep it white like the phones.
const WEB_THUMB: Record<string, string> = Platform.OS === "web" ? { activeThumbColor: "#FFFFFF" } : {};

export function groupAutomations(list: Automation[]): [string, Automation[]][] {
	const groups = new Map<string, Automation[]>();
	for (const a of list) {
		const g = a.group || "Other";
		groups.set(g, [...(groups.get(g) ?? []), a]);
	}
	return [...groups.entries()];
}

export default function AutomationsScreen() {
	const t = useTheme();
	const tz = useBusinessTz();
	const { api } = useSession();
	const r = useResource(async (x) => (await x.automations()).automations);
	const [busy, setBusy] = useState<number | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const [result, setResult] = useState<{ text: string; tone: "good" | "danger" } | null>(null);
	const [trying, setTrying] = useState<number | "all" | null>(null);

	const tryOne = async (a: Automation) => {
		setTrying(a.number);
		setResult(null);
		try {
			const res = await api.tryAutomation(a.number);
			setResult({ text: `${a.name}: ${res.simulated} written to the practice outbox, ${res.awaiting_approval} waiting in Approve, ${res.owner_tasks} tasks for you. Nothing was sent.`, tone: "good" });
		} catch (e) {
			setResult({ text: `${a.name}: ${refusalWords(e)}`, tone: "danger" });
		} finally {
			setTrying(null);
		}
	};
	const runAll = async () => {
		setTrying("all");
		setResult(null);
		try {
			const res = await api.runAutomations();
			setResult({ text: `Ran everything that's due: ${res.simulated} written to the practice outbox, ${res.awaiting_approval} waiting in Approve, ${res.skipped} skipped, ${res.failed} failed. Nothing was sent.`, tone: res.failed > 0 ? "danger" : "good" });
			void r.refresh();
		} catch (e) {
			setResult({ text: refusalWords(e), tone: "danger" });
		} finally {
			setTrying(null);
		}
	};

	const flip = async (a: Automation, on: boolean) => {
		setBusy(a.number);
		setProblem(null);
		r.setData((prev) => prev?.map((x) => (x.number === a.number ? { ...x, on } : x)) ?? prev);
		try {
			const saved = await api.switchAutomation(a.number, on);
			r.setData((prev) => prev?.map((x) => (x.number === a.number ? saved : x)) ?? prev);
		} catch (e) {
			r.setData((prev) => prev?.map((x) => (x.number === a.number ? { ...x, on: a.on } : x)) ?? prev);
			setProblem(`Couldn't switch "${a.name}". ${e instanceof Error ? e.message : ""}`.trim());
		} finally {
			setBusy(null);
		}
	};

	return (
		<Screen>
			<ScreenHeader title="Automations" back subtitle="Every one is off until you turn it on" />
			{problem ? (
				<View style={[styles.problem, { backgroundColor: t.dangerSoft }]} accessibilityRole="alert">
					<Txt color={t.danger}>{problem}</Txt>
				</View>
			) : null}
			{result ? <Notice text={result.text} tone={result.tone} testID="automations-result" /> : null}
			{r.loading ? (
				<LoadingView />
			) : !r.data ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ paddingBottom: space.xxl }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
				>
					<View style={{ paddingHorizontal: space.l, gap: space.s }}>
						<Button label="Run what's due now" kind="secondary" icon="play-outline" onPress={() => void runAll()} busy={trying === "all"} testID="automations-run" />
						<Txt variant="small" muted>
							Running and trying write to the practice outbox only. Nothing goes to a customer from here.
						</Txt>
					</View>
					{groupAutomations(r.data).map(([group, items]) => (
						<View key={group}>
							<SectionTitle>{group}</SectionTitle>
							<View style={{ paddingHorizontal: space.l }}>
								<Card style={{ padding: 0, gap: 0 }}>
									{items.map((a, i) => (
										<View key={a.number} style={[styles.row, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border }]}>
											<View style={{ flex: 1, gap: 2 }}>
												<Txt variant="heading">{a.name}</Txt>
												<Txt variant="small" muted>
													{a.plain}
												</Txt>
												<Txt variant="tiny" muted>
													{!a.runnable ? "Runs during calls" : a.last_run_at ? `Last ran ${formatWhen(a.last_run_at, tz)}` : "Hasn't run yet"}
												</Txt>
												{a.runnable ? (
													<Button
														label={a.on ? "Try it" : "Turn on to try"}
														kind="ghost"
														icon="flask-outline"
														onPress={() => void tryOne(a)}
														disabled={!a.on}
														busy={trying === a.number}
														style={{ alignSelf: "flex-start", minHeight: 40, paddingHorizontal: 0 }}
														accessibilityLabel={`Try ${a.name}`}
														testID={`try-${a.number}`}
													/>
												) : null}
											</View>
											<Switch
												value={a.on}
												onValueChange={(v) => void flip(a, v)}
												disabled={busy === a.number}
												trackColor={{ true: t.primary, false: t.border }}
												thumbColor="#FFFFFF"
												{...WEB_THUMB}
												accessibilityLabel={`${a.name}, ${a.on ? "on" : "off"}`}
												testID={`switch-${a.number}`}
											/>
										</View>
									))}
								</Card>
							</View>
						</View>
					))}
				</ScrollView>
			)}
		</Screen>
	);
}

const styles = StyleSheet.create({
	row: { flexDirection: "row", alignItems: "center", gap: space.m, padding: space.l, minHeight: TAP + 20 },
	problem: { marginHorizontal: space.l, padding: space.m, borderRadius: 10 },
});
