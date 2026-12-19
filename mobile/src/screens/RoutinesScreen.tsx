import { useRouter } from "expo-router";
import { useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { isApiError } from "../api/client";
import { type Routine, type RoutineProposal, RUN_WORDS } from "../api/routines";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatWhen } from "../lib/format";
import { refusalWords } from "../lib/refusals";
import { useSession } from "../session/SessionContext";
import { Button, Card, ConfirmSheet, EmptyView, ErrorView, Field, LoadingView, Notice, Pill, Screen, ScreenHeader, Sheet, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";

/** A computer from before routines answers 404 on /routines. */
export const OLD_COMPUTER = "This computer doesn't have routines yet. Update Gandalf on the computer, then look again.";

export function isOldComputer(e: unknown): boolean {
	return isApiError(e) && e.status === 404;
}

/** Where a routine stands, in one line. */
export function routineLine(r: Routine, tz: string, now = new Date()): string {
	if (r.attention_words) return r.attention_words;
	const next = r.state === "paused" ? "Paused" : r.next_run_at ? `Next ${formatWhen(r.next_run_at, tz, now)}` : "Not scheduled";
	const last = r.last_run ? `${RUN_WORDS[r.last_run.state]} ${formatWhen(r.last_run.finished_at ?? r.last_run.created_at, tz, now)}` : "Hasn't run yet";
	return `${next} · Last: ${last}`;
}

export default function RoutinesScreen() {
	const t = useTheme();
	const tz = useBusinessTz();
	const router = useRouter();
	const { api } = useSession();
	const r = useResource(async (x) => (await x.routines()).routines);
	const [adding, setAdding] = useState(false);
	const [words, setWords] = useState("");
	const [reading, setReading] = useState(false);
	const [question, setQuestion] = useState<string | null>(null);
	const [proposal, setProposal] = useState<RoutineProposal | null>(null);
	const [saving, setSaving] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);

	const read = async () => {
		setReading(true);
		setQuestion(null);
		try {
			const res = await api.proposeRoutine(words.trim());
			setAdding(false);
			setProposal(res.proposal);
		} catch (e) {
			// The computer's one question, word for word, when it could not read the sentence.
			setQuestion(isApiError(e) && e.code === "not_understood" ? e.message : refusalWords(e));
		} finally {
			setReading(false);
		}
	};

	const save = async () => {
		if (!proposal) return;
		setSaving(true);
		try {
			const res = await api.saveRoutine(proposal);
			r.setData((prev) => [...(prev ?? []), res.routine]);
			setNotice({ text: `Saved. ${res.routine.read_back}`, tone: "good" });
			setProposal(null);
			setWords("");
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
			setProposal(null);
		} finally {
			setSaving(false);
		}
	};

	const act = async (routine: Routine, what: "pause" | "resume" | "run") => {
		setBusy(`${what}:${routine.id}`);
		setNotice(null);
		try {
			if (what === "run") {
				const res = await api.runRoutine(routine.id);
				setNotice({ text: res.note, tone: "good" });
				void r.refresh();
			} else {
				const res = what === "pause" ? await api.pauseRoutine(routine.id) : await api.resumeRoutine(routine.id);
				r.setData((prev) => prev?.map((x) => (x.id === routine.id ? res.routine : x)) ?? prev);
			}
		} catch (e) {
			setNotice({ text: isApiError(e) && (e.code === "running" || e.code === "already") ? e.message : refusalWords(e), tone: "danger" });
		} finally {
			setBusy(null);
		}
	};

	return (
		<Screen>
			<ScreenHeader title="Routines" back subtitle="Say it once; it's done on schedule" />
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="routines-notice" /> : null}
			{r.loading ? (
				<LoadingView />
			) : !r.data ? (
				isOldComputer(r.error) ? (
					<EmptyView icon="cloud-offline-outline" title="Not on this computer yet" detail={OLD_COMPUTER} />
				) : (
					<ErrorView error={r.error} onRetry={r.reload} />
				)
			) : (
				<ScrollView
					contentContainerStyle={{ padding: space.l, gap: space.m, paddingBottom: space.xxl }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
				>
					<Button label="Add a routine" icon="add-outline" onPress={() => setAdding(true)} testID="routines-add" />
					<Txt variant="small" muted>
						Each run is a task for your assistant on the computer. Anything it would send to a customer, or any payment, waits for you in Approve.
					</Txt>
					{r.data.length === 0 ? (
						<EmptyView icon="repeat-outline" title="No routines yet" detail='Try: "every Monday at 8, check unpaid invoices and tell me".' />
					) : (
						r.data.map((x) => (
							<Card key={x.id}>
								<View style={{ flexDirection: "row", gap: space.s, alignItems: "center" }}>
									<Pill label={x.state === "active" ? "On" : "Paused"} tone={x.state === "active" ? "good" : "plain"} />
									{x.attention ? <Pill label="Not moving" tone="danger" /> : null}
								</View>
								<Txt variant="heading" testID={`routine-${x.id}`}>
									{x.read_back}
								</Txt>
								<Txt variant="small" muted color={x.attention ? t.danger : undefined}>
									{routineLine(x, tz)}
								</Txt>
								{x.last_run?.result ? (
									<Txt variant="small" numberOfLines={3}>
										{x.last_run.result}
									</Txt>
								) : null}
								<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
									<Button
										label={x.state === "active" ? "Pause" : "Turn on"}
										kind="secondary"
										icon={x.state === "active" ? "pause-outline" : "play-outline"}
										onPress={() => void act(x, x.state === "active" ? "pause" : "resume")}
										busy={busy === `pause:${x.id}` || busy === `resume:${x.id}`}
										accessibilityLabel={`${x.state === "active" ? "Pause" : "Turn on"}: ${x.read_back}`}
										testID={`routine-toggle-${x.id}`}
									/>
									<Button
										label="Run now"
										kind="secondary"
										icon="flash-outline"
										onPress={() => void act(x, "run")}
										busy={busy === `run:${x.id}`}
										accessibilityLabel={`Run now: ${x.read_back}`}
										testID={`routine-run-${x.id}`}
									/>
									<Button label="History" kind="ghost" onPress={() => router.push(`/routines/${x.id}`)} accessibilityLabel={`History: ${x.read_back}`} />
								</View>
							</Card>
						))
					)}
				</ScrollView>
			)}
			<Sheet
				visible={adding}
				title="Add a routine"
				detail="Say when and what, in one sentence. The computer reads it and shows you what it understood before anything is saved."
				onClose={() => setAdding(false)}
			>
				<Field
					label="When and what"
					value={words}
					onChangeText={setWords}
					placeholder="every weekday at 4pm, send me tomorrow's visits"
					multiline
					maxLength={600}
					testID="routine-words"
				/>
				{question ? <Notice text={question} tone="plain" testID="routine-question" /> : null}
				<Button label="Read it" onPress={() => void read()} busy={reading} disabled={words.trim() === ""} testID="routine-read" />
			</Sheet>
			<ConfirmSheet
				visible={proposal !== null}
				title="Save this routine?"
				detail={proposal?.question ?? ""}
				confirmLabel="Save"
				onConfirm={() => void save()}
				onCancel={() => setProposal(null)}
				busy={saving}
			/>
		</Screen>
	);
}
