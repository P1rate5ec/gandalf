import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { isApiError } from "../api/client";
import { type Routine, type RoutineRun, RUN_WORDS } from "../api/routines";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatWhen } from "../lib/format";
import { refusalWords } from "../lib/refusals";
import { useSession } from "../session/SessionContext";
import { Button, Card, ConfirmSheet, EmptyView, ErrorView, LoadingView, Notice, Pill, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";
import { routineLine } from "./RoutinesScreen";

/** How a run came about, in plain words. */
export function runHow(run: RoutineRun): string {
	if (run.trigger === "run_now") return "You asked to run it now";
	if (run.missed > 0) return `On schedule, late: the computer was off for ${run.missed} earlier ${run.missed === 1 ? "time" : "times"}, run once, not repeated`;
	return "On schedule";
}

export default function RoutineScreen() {
	const t = useTheme();
	const tz = useBusinessTz();
	const router = useRouter();
	const { api } = useSession();
	const { id } = useLocalSearchParams<{ id: string }>();
	const r = useResource((x) => x.routine(String(id)), String(id));
	const [busy, setBusy] = useState<string | null>(null);
	const [deleting, setDeleting] = useState(false);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);

	const act = async (routine: Routine, what: "pause" | "resume" | "run") => {
		setBusy(what);
		setNotice(null);
		try {
			if (what === "run") {
				const res = await api.runRoutine(routine.id);
				setNotice({ text: res.note, tone: "good" });
			} else {
				const res = what === "pause" ? await api.pauseRoutine(routine.id) : await api.resumeRoutine(routine.id);
				r.setData((prev) => (prev ? { ...prev, routine: res.routine } : prev));
			}
			void r.refresh();
		} catch (e) {
			setNotice({ text: isApiError(e) && (e.code === "running" || e.code === "already") ? e.message : refusalWords(e), tone: "danger" });
		} finally {
			setBusy(null);
		}
	};

	const remove = async (routine: Routine) => {
		setBusy("delete");
		try {
			await api.deleteRoutine(routine.id);
			setDeleting(false);
			router.back();
		} catch (e) {
			setDeleting(false);
			setNotice({ text: refusalWords(e), tone: "danger" });
		} finally {
			setBusy(null);
		}
	};

	return (
		<Screen>
			<ScreenHeader title="Routine" back />
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="routine-notice" /> : null}
			{r.loading ? (
				<LoadingView />
			) : !r.data ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ paddingBottom: space.xxl }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
				>
					<View style={{ padding: space.l, gap: space.m }}>
						<Card>
							<Pill label={r.data.routine.state === "active" ? "On" : "Paused"} tone={r.data.routine.state === "active" ? "good" : "plain"} />
							<Txt variant="heading">{r.data.routine.read_back}</Txt>
							<Txt variant="small" muted color={r.data.routine.attention ? t.danger : undefined}>
								{routineLine(r.data.routine, tz)}
							</Txt>
						</Card>
						<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
							<Button
								label={r.data.routine.state === "active" ? "Pause" : "Turn on"}
								kind="secondary"
								icon={r.data.routine.state === "active" ? "pause-outline" : "play-outline"}
								onPress={() => void act(r.data!.routine, r.data!.routine.state === "active" ? "pause" : "resume")}
								busy={busy === "pause" || busy === "resume"}
								testID="routine-toggle"
							/>
							<Button
								label="Run now"
								kind="secondary"
								icon="flash-outline"
								onPress={() => void act(r.data!.routine, "run")}
								busy={busy === "run"}
								testID="routine-run"
							/>
							<Button label="Delete" kind="danger" icon="trash-outline" onPress={() => setDeleting(true)} testID="routine-delete" />
						</View>
					</View>
					<SectionTitle>History</SectionTitle>
					<View style={{ paddingHorizontal: space.l, gap: space.s }}>
						{r.data.runs.length === 0 ? (
							<EmptyView icon="time-outline" title="It hasn't run yet" />
						) : (
							r.data.runs.map((run) => (
								<Card key={run.id}>
									<View style={{ flexDirection: "row", gap: space.s, alignItems: "center" }}>
										<Pill
											label={RUN_WORDS[run.state]}
											tone={run.state === "done" ? "good" : run.state === "failed" ? "danger" : run.state === "waiting_approval" ? "accent" : "plain"}
										/>
										<Txt variant="small" muted>
											{formatWhen(run.started_at ?? run.created_at, tz)}
										</Txt>
									</View>
									<Txt variant="small" muted>
										{runHow(run)}
									</Txt>
									{run.result ? <Txt>{run.result}</Txt> : null}
									{run.state === "waiting_approval" ? (
										<Button label="Open Approve" kind="ghost" icon="checkmark-circle-outline" onPress={() => router.push("/approve")} />
									) : null}
								</Card>
							))
						)}
					</View>
				</ScrollView>
			)}
			<ConfirmSheet
				visible={deleting}
				title="Delete this routine?"
				detail={r.data ? `${r.data.routine.read_back} It stops for good; its history stays on the computer.` : ""}
				confirmLabel="Delete"
				danger
				onConfirm={() => r.data && void remove(r.data.routine)}
				onCancel={() => setDeleting(false)}
				busy={busy === "delete"}
			/>
		</Screen>
	);
}
