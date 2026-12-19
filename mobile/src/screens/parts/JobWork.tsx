import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { isApiError } from "../../api/client";
import { CHECKLIST_LABEL_MAX, clockFace, hoursWords, type JobChecklist, type JobTime, parseWallMinute, wallMinute } from "../../api/jobsched";
import { useBusinessTz } from "../../hooks/useBusinessTz";
import { useResource } from "../../hooks/useResource";
import { containsCardNumber, formatDay, formatTime, plainWord, redactCards } from "../../lib/format";
import { refusalWords } from "../../lib/refusals";
import { QUEUED_WORDS, useField } from "../../offline/FieldContext";
import { cachedAt } from "../../offline/offlineApi";
import type { QueuedAction } from "../../offline/queue";
import { useApi } from "../../session/SessionContext";
import { Button, Card, Field, IconButton, Notice, Pill, SectionTitle, Txt } from "../../ui/components";
import { space, useTheme } from "../../ui/theme";

// The job screen's checklist and clock (lane jobsched, D-185, D-186; contract section "jobsched").
// The owner's own records, never shown to a customer. A line added, a tick, clock in and clock out
// may wait in the field queue while the computer can't be reached; they are shown as waiting.
// Reordering, removing, templates and corrections need the computer. Only the owner is clocked:
// there is no crew record (FL-392).

export const WORK_WORDS = {
	needsComputer: "Reordering, removing, saved lists and corrections need your computer.",
	waiting: "Saved on this phone, waiting to send",
	elsewhere: "The clock is running on another job. Clock out there first.",
	badTime: "Type the day and time like 2030-01-31 08:30.",
	card: "A card number is never kept.",
} as const;

/** The computer's own sentence for a refusal of this lane's routes (it says why), else the usual words. */
function workWords(e: unknown): string {
	if (isApiError(e) && e.kind === "server" && e.message && ["refused", "conflict", "not_found"].includes(e.code)) return `${e.message} Nothing was done.`;
	return refusalWords(e);
}

type Note = { text: string; tone: "good" | "danger" } | null;

const ofJob = (jobId: string) => (i: QueuedAction) => "job_id" in i && i.job_id === jobId;

export function JobChecklistCard({ jobId, jobTitle, offline }: { jobId: string; jobTitle: string; offline: boolean }) {
	const t = useTheme();
	const field = useField();
	const api = useApi();
	const r = useResource((x) => x.jobChecklist(jobId), jobId);
	const [label, setLabel] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const [note, setNote] = useState<Note>(null);
	const list: JobChecklist | null = r.data;
	const away = offline || cachedAt(list) !== undefined;
	const queued = field.items.filter(ofJob(jobId));
	const waitingAdds = queued.filter((i) => i.kind === "checklist_add");
	// The last waiting tick of each line decides how it is shown until the computer has it.
	const waitingTicks = new Map<string, boolean>();
	for (const i of queued) if (i.kind === "checklist_tick") waitingTicks.set(i.item_id, i.done);
	const card = containsCardNumber(label);
	const items = list?.items ?? [];
	const doneCount = items.filter((i) => waitingTicks.get(i.id) ?? i.done).length;

	const act = async (what: string, work: () => Promise<Note>) => {
		setBusy(what);
		setNote(null);
		try {
			setNote(await work());
			void r.refresh();
		} catch (e) {
			setNote({ text: workWords(e), tone: "danger" });
		} finally {
			setBusy(null);
		}
	};

	const add = () =>
		act("add", async () => {
			const words = label.trim();
			const out = await field.run({ kind: "checklist_add", job_id: jobId, job_title: jobTitle, label: words });
			setLabel("");
			return out.sent ? null : { text: QUEUED_WORDS, tone: "good" };
		});

	const tick = (id: string, words: string, done: boolean) =>
		act(`tick-${id}`, async () => {
			const out = await field.run({
				kind: "checklist_tick",
				job_id: jobId,
				job_title: jobTitle,
				item_id: id,
				label: words,
				done,
				at: new Date().toISOString(),
			});
			if (out.sent) r.setData((prev) => (prev ? { ...prev, items: prev.items.map((i) => (i.id === id ? { ...i, done } : i)) } : prev));
			return out.sent ? null : { text: QUEUED_WORDS, tone: "good" };
		});

	const move = (at: number, by: -1 | 1) =>
		act(`move-${at}`, async () => {
			const ids = items.map((i) => i.id);
			const to = at + by;
			[ids[at], ids[to]] = [ids[to]!, ids[at]!];
			await api.reorderChecklist(jobId, ids);
			return null;
		});

	return (
		<>
			<SectionTitle>{items.length === 0 ? "Checklist" : `Checklist (${doneCount} of ${items.length} done)`}</SectionTitle>
			<View style={{ paddingHorizontal: space.l, gap: space.s }}>
				{note ? <Notice text={note.text} tone={note.tone} testID="checklist-notice" /> : null}
				<Card>
					{items.map((item, at) => {
						const done = waitingTicks.get(item.id) ?? item.done;
						const waiting = waitingTicks.has(item.id);
						return (
							<View key={item.id} style={{ flexDirection: "row", alignItems: "center", gap: space.xs }} testID={`checklist-item-${item.id}`}>
								<IconButton
									icon={done ? "checkbox" : "square-outline"}
									label={done ? `Done: ${item.label}. Tap if it is not done after all.` : `Not done: ${item.label}. Tap when it is done.`}
									onPress={() => void tick(item.id, item.label, !done)}
									disabled={busy !== null}
									color={t.text}
									testID={`checklist-tick-${item.id}`}
								/>
								<View style={{ flex: 1 }}>
									<Txt style={done ? { textDecorationLine: "line-through" } : undefined} muted={done}>
										{redactCards(item.label)}
									</Txt>
									{waiting ? (
										<Txt variant="tiny" muted>
											{WORK_WORDS.waiting}
										</Txt>
									) : null}
								</View>
								{away ? null : (
									<>
										<IconButton
											icon="arrow-up"
											label={`Move up: ${item.label}`}
											onPress={() => void move(at, -1)}
											disabled={busy !== null || at === 0}
											size={36}
											iconSize={18}
											testID={`checklist-up-${item.id}`}
										/>
										<IconButton
											icon="arrow-down"
											label={`Move down: ${item.label}`}
											onPress={() => void move(at, 1)}
											disabled={busy !== null || at === items.length - 1}
											size={36}
											iconSize={18}
											testID={`checklist-down-${item.id}`}
										/>
										<IconButton
											icon="trash-outline"
											label={`Remove: ${item.label}`}
											onPress={() =>
												void act(`remove-${item.id}`, async () => {
													await api.removeChecklistItem(jobId, item.id);
													return null;
												})
											}
											disabled={busy !== null}
											size={36}
											iconSize={18}
											testID={`checklist-remove-${item.id}`}
										/>
									</>
								)}
							</View>
						);
					})}
					{waitingAdds.map((w) =>
						w.kind === "checklist_add" ? (
							<View key={w.key} style={{ gap: 2, paddingVertical: space.xs }} testID={`checklist-waiting-${w.key}`}>
								<Txt>{redactCards(w.label)}</Txt>
								<Txt variant="tiny" muted>
									{w.state === "stopped" ? "Not sent: open the waiting list" : WORK_WORDS.waiting}
								</Txt>
							</View>
						) : null,
					)}
					{items.length === 0 && waitingAdds.length === 0 ? (
						<Txt muted>{r.loading ? "Loading the checklist…" : r.error && !list ? "The checklist can't be shown right now." : "No lines yet."}</Txt>
					) : null}
				</Card>
				<Field
					label="Add a line"
					value={label}
					onChangeText={setLabel}
					maxLength={CHECKLIST_LABEL_MAX}
					placeholder="e.g. Seal the window frames"
					testID="checklist-input"
				/>
				{card ? <Txt color={t.danger}>{WORK_WORDS.card}</Txt> : null}
				<Button
					label="Add to the checklist"
					icon="add"
					kind="secondary"
					onPress={() => void add()}
					busy={busy === "add"}
					disabled={!label.trim() || card || (busy !== null && busy !== "add") || !list}
					testID="checklist-add"
				/>
				{list && !away && list.job_type !== null && list.template !== null ? (
					<Button
						label={`Add the lines saved for ${plainWord(list.job_type)} jobs (${list.template.lines})`}
						kind="ghost"
						onPress={() => void act("apply", async () => ({ text: `${(await api.applyChecklistTemplate(jobId)).added} lines added.`, tone: "good" }))}
						busy={busy === "apply"}
						disabled={busy !== null && busy !== "apply"}
						testID="checklist-template-apply"
					/>
				) : null}
				{list && !away && list.job_type !== null && items.length > 0 ? (
					<Button
						label={`Save these lines for every ${plainWord(list.job_type)} job`}
						kind="ghost"
						onPress={() =>
							void act("save", async () => ({
								text: `Saved ${(await api.saveChecklistTemplate(jobId)).lines} lines for ${plainWord(list.job_type)} jobs.`,
								tone: "good",
							}))
						}
						busy={busy === "save"}
						disabled={busy !== null && busy !== "save"}
						testID="checklist-template-save"
					/>
				) : null}
				{away ? (
					<Txt variant="small" muted testID="checklist-offline">
						{WORK_WORDS.needsComputer}
					</Txt>
				) : null}
			</View>
		</>
	);
}

/** What the clock shows: the computer's view, with clock ins and outs still waiting on the phone. */
export function clockState(time: JobTime | null, waiting: readonly QueuedAction[]): { running: { started_at: string; waiting: boolean } | null } {
	let running: { started_at: string; waiting: boolean } | null = time?.running ? { started_at: time.running.started_at, waiting: false } : null;
	for (const w of waiting) {
		if (w.kind === "clock_in") running = { started_at: w.at, waiting: true };
		if (w.kind === "clock_out") running = null;
	}
	return { running };
}

export function JobClockCard({ jobId, jobTitle, offline, now = Date.now }: { jobId: string; jobTitle: string; offline: boolean; now?: () => number }) {
	const t = useTheme();
	const tz = useBusinessTz();
	const field = useField();
	const api = useApi();
	const r = useResource((x) => x.jobTime(jobId), jobId);
	const time = r.data;
	const away = offline || cachedAt(time) !== undefined;
	const waiting = field.items.filter(ofJob(jobId)).filter((i) => i.kind === "clock_in" || i.kind === "clock_out");
	const { running } = clockState(time, waiting);
	const [busy, setBusy] = useState<string | null>(null);
	const [note, setNote] = useState<Note>(null);
	const [editing, setEditing] = useState<{ id: string; start: string; end: string | null } | null>(null);
	// The computer's clock minus the phone's, as of the last answer: the face counts on the computer's time.
	const skew = useMemo(() => (time ? Date.parse(time.now) - now() : 0), [time, now]);
	const [tick, setTick] = useState(() => now());
	useEffect(() => {
		if (!running) return;
		setTick(now());
		const id = setInterval(() => setTick(now()), 1000);
		return () => clearInterval(id);
	}, [running, now]);
	const runningSeconds = running ? Math.max(0, Math.floor((tick + (running.waiting ? 0 : skew) - Date.parse(running.started_at)) / 1000)) : 0;
	const total = (time?.total_seconds ?? 0) + runningSeconds;

	const act = async (what: string, work: () => Promise<Note>) => {
		setBusy(what);
		setNote(null);
		try {
			setNote(await work());
			void r.refresh();
		} catch (e) {
			setNote({ text: workWords(e), tone: "danger" });
		} finally {
			setBusy(null);
		}
	};

	const clock = (kind: "clock_in" | "clock_out") =>
		act(kind, async () => {
			const out = await field.run({ kind, job_id: jobId, job_title: jobTitle, at: new Date(now()).toISOString() });
			return out.sent ? null : { text: QUEUED_WORDS, tone: "good" };
		});

	const saveEdit = () =>
		act("edit", async () => {
			if (!editing) return null;
			const start = parseWallMinute(editing.start, tz);
			const end = editing.end === null ? null : parseWallMinute(editing.end, tz);
			if (start === null || (editing.end !== null && end === null)) return { text: WORK_WORDS.badTime, tone: "danger" };
			await api.editTimeEntry(jobId, editing.id, start, end);
			setEditing(null);
			return { text: "Times corrected. The change is kept on the computer's record.", tone: "good" };
		});

	const elsewhere = !running && time?.running_elsewhere != null && !waiting.some((w) => w.kind === "clock_out");
	return (
		<>
			<SectionTitle>Time on this job</SectionTitle>
			<View style={{ paddingHorizontal: space.l, gap: space.s }}>
				{note ? <Notice text={note.text} tone={note.tone} testID="clock-notice" /> : null}
				<Card>
					{running ? (
						<>
							<Txt variant="title" testID="clock-face" accessibilityLabel={`Clock running: ${hoursWords(runningSeconds)}`}>
								{clockFace(runningSeconds)}
							</Txt>
							<Txt muted testID="clock-since">{`Running since ${formatTime(running.started_at, tz)}${running.waiting ? ` · ${WORK_WORDS.waiting}` : ""}`}</Txt>
						</>
					) : (
						<Txt muted testID="clock-stopped">
							{r.loading ? "Loading the time…" : r.error && !time ? "The time can't be shown right now." : "The clock is not running."}
						</Txt>
					)}
					<Txt testID="clock-total">{`Total on this job: ${hoursWords(total)}`}</Txt>
					<Txt variant="tiny" muted>
						Only your own time is recorded: there is no crew list yet.
					</Txt>
				</Card>
				{elsewhere ? (
					<Txt muted testID="clock-elsewhere">
						{WORK_WORDS.elsewhere}
					</Txt>
				) : null}
				{running ? (
					<Button
						label="Clock out"
						icon="stop-circle-outline"
						kind="danger"
						onPress={() => void clock("clock_out")}
						busy={busy === "clock_out"}
						disabled={busy !== null || !time}
						testID="clock-out"
					/>
				) : (
					<Button
						label="Clock in"
						icon="play-circle-outline"
						kind="good"
						onPress={() => void clock("clock_in")}
						busy={busy === "clock_in"}
						disabled={busy !== null || !time || elsewhere}
						testID="clock-in"
					/>
				)}
				{(time?.entries ?? []).length > 0 ? (
					<Card>
						{(time?.entries ?? []).map((e) =>
							editing?.id === e.id ? (
								<View key={e.id} style={{ gap: space.s }} testID={`time-edit-${e.id}`}>
									<Field label={`Started (${tz})`} value={editing.start} onChangeText={(v) => setEditing({ ...editing, start: v })} testID="time-edit-start" />
									{editing.end !== null ? (
										<Field label={`Ended (${tz})`} value={editing.end} onChangeText={(v) => setEditing({ ...editing, end: v })} testID="time-edit-end" />
									) : null}
									<View style={{ flexDirection: "row", gap: space.s }}>
										<Button
											label="Save times"
											onPress={() => void saveEdit()}
											busy={busy === "edit"}
											disabled={busy !== null}
											style={{ flex: 1 }}
											testID="time-edit-save"
										/>
										<Button
											label="Cancel"
											kind="secondary"
											onPress={() => setEditing(null)}
											disabled={busy !== null}
											style={{ flex: 1 }}
											testID="time-edit-cancel"
										/>
									</View>
									<Button
										label="Remove this entry"
										kind="ghost"
										onPress={() =>
											void act("remove", async () => {
												await api.removeTimeEntry(jobId, e.id);
												setEditing(null);
												return { text: "Entry removed from the total.", tone: "good" };
											})
										}
										busy={busy === "remove"}
										disabled={busy !== null}
										testID="time-edit-remove"
									/>
								</View>
							) : (
								<View key={e.id} style={{ flexDirection: "row", alignItems: "center", gap: space.s }} testID={`time-entry-${e.id}`}>
									<View style={{ flex: 1, gap: 2 }}>
										<Txt>{`${formatDay(e.started_at, tz)}, ${formatTime(e.started_at, tz)} – ${e.ended_at ? formatTime(e.ended_at, tz) : "running"}`}</Txt>
										<Txt variant="tiny" muted>
											{e.seconds === null ? "Clock running" : hoursWords(e.seconds)}
										</Txt>
									</View>
									{e.edited ? <Pill label="Corrected" /> : null}
									{away ? null : (
										<IconButton
											icon="create-outline"
											label={`Correct the entry that started ${formatTime(e.started_at, tz)}`}
											onPress={() => setEditing({ id: e.id, start: wallMinute(e.started_at, tz), end: e.ended_at ? wallMinute(e.ended_at, tz) : null })}
											disabled={busy !== null}
											color={t.text}
											testID={`time-correct-${e.id}`}
										/>
									)}
								</View>
							),
						)}
					</Card>
				) : null}
			</View>
		</>
	);
}
