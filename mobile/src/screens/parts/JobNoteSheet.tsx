import { useState } from "react";
import { ScrollView, View } from "react-native";
import { isApiError } from "../../api/client";
import { JOB_NOTE_MAX } from "../../api/field";
import { useResource } from "../../hooks/useResource";
import { containsCardNumber } from "../../lib/format";
import { haptic } from "../../lib/haptics";
import { refusalWords } from "../../lib/refusals";
import { QUEUED_WORDS, useField } from "../../offline/FieldContext";
import { Button, Field, Icon, Notice, Sheet, Txt } from "../../ui/components";
import { PressableScale } from "../../ui/motion";
import { radius, space, useTheme } from "../../ui/theme";

/*
 * A note on a job, written from Home (lane phoneroutes, D-178, closes FL-307): the owner picks the
 * job, writes the words and saves; the note goes straight to the job (`POST /jobs/:id/notes`), not
 * through the assistant. It is the same safe action as the note box on the job's own screen (lane
 * field, D-168): sent with a replay key, and kept on the phone to send later when the computer
 * can't be reached. Nothing is sent to a customer.
 */

export const JOB_NOTE_SHEET = {
	detail: "Pick the job, write the note, save. It's kept on the job for you; no customer sees it.",
	saved: (job: string) => `Note added to ${job}.`,
	queued: (job: string) => `${QUEUED_WORDS} (Note for ${job}.)`,
	card: "A card number is never kept in a note. Take it out.",
	none: "No jobs yet. A note needs a job to go on.",
	offline: "Can't reach your computer, and the jobs aren't kept on this phone yet. Try again when it answers.",
	failed: "The jobs didn't load. Close this and try again.",
};

export function JobNoteSheet({ onClose, onSaved }: { onClose: () => void; onSaved: (words: string) => void }) {
	const t = useTheme();
	const field = useField();
	const jobs = useResource((x) => x.jobs());
	const [jobId, setJobId] = useState<string | null>(null);
	const [note, setNote] = useState("");
	const [saving, setSaving] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const list = jobs.data?.jobs ?? [];
	const picked = list.find((j) => j.id === jobId) ?? null;
	const card = containsCardNumber(note);

	const save = async () => {
		const words = note.trim();
		if (!picked || !words || card || saving) return;
		setSaving(true);
		setProblem(null);
		try {
			const out = await field.run({ kind: "job_note", job_id: picked.id, job_title: picked.title, text: words, source: "typed" });
			haptic("success");
			onSaved(out.sent ? JOB_NOTE_SHEET.saved(picked.title) : JOB_NOTE_SHEET.queued(picked.title));
		} catch (e) {
			setProblem(refusalWords(e));
		} finally {
			setSaving(false);
		}
	};

	return (
		<Sheet visible title="Job note" detail={JOB_NOTE_SHEET.detail} onClose={onClose}>
			<Txt variant="small" muted accessibilityRole="header">
				Which job
			</Txt>
			{list.length === 0 ? (
				<Txt muted testID="job-note-sheet-empty">
					{jobs.loading
						? "Loading your jobs…"
						: jobs.error && !jobs.data
							? isApiError(jobs.error) && jobs.error.kind === "offline"
								? JOB_NOTE_SHEET.offline
								: JOB_NOTE_SHEET.failed
							: JOB_NOTE_SHEET.none}
				</Txt>
			) : (
				<ScrollView style={{ maxHeight: 220 }} keyboardShouldPersistTaps="handled" testID="job-note-sheet-jobs">
					{list.map((j) => {
						const on = j.id === jobId;
						return (
							<PressableScale
								key={j.id}
								scaleTo={0.98}
								onPress={() => {
									haptic("select");
									setJobId(j.id);
								}}
								accessibilityRole="radio"
								accessibilityState={{ selected: on, checked: on }}
								accessibilityLabel={j.contact ? `${j.title}, ${j.contact}` : j.title}
								testID={`job-note-sheet-job-${j.id}`}
								style={({ pressed }) => [
									{ flexDirection: "row", alignItems: "center", gap: space.m, minHeight: 48, paddingHorizontal: space.m, borderRadius: radius.s },
									{ backgroundColor: on || pressed ? t.cardAlt : "transparent" },
								]}
							>
								<Icon name={on ? "radio-button-on" : "radio-button-off"} size={20} color={on ? t.accentInk : t.muted} />
								<View style={{ flex: 1 }}>
									<Txt numberOfLines={1}>{j.title}</Txt>
									{j.contact ? (
										<Txt variant="small" muted numberOfLines={1}>
											{j.contact}
										</Txt>
									) : null}
								</View>
							</PressableScale>
						);
					})}
				</ScrollView>
			)}
			<Field
				label="Note"
				value={note}
				onChangeText={setNote}
				multiline
				maxLength={JOB_NOTE_MAX}
				placeholder="What should be remembered about this job"
				testID="job-note-sheet-input"
			/>
			{card ? (
				<Txt color={t.danger} testID="job-note-sheet-card">
					{JOB_NOTE_SHEET.card}
				</Txt>
			) : null}
			{problem ? <Notice text={problem} tone="danger" testID="job-note-sheet-problem" /> : null}
			<Button
				label="Save note"
				icon="create-outline"
				onPress={() => void save()}
				busy={saving}
				disabled={!picked || !note.trim() || card}
				testID="job-note-sheet-save"
			/>
		</Sheet>
	);
}
