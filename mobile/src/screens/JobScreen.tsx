import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { MAX_CAPTION } from "../api/client";
import { JOB_NOTE_MAX, type NoteSource } from "../api/field";
import type { JobPhotoStage, PhotoUpload } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { containsCardNumber, formatDay, formatMoney, formatWhen, plainWord, redactCards } from "../lib/format";
import { type PickResult, pickPhoto } from "../lib/photo";
import { refusalWords } from "../lib/refusals";
import { QUEUED_WORDS, useField } from "../offline/FieldContext";
import { cachedAt } from "../offline/offlineApi";
import { OfflineNote, QueueBar } from "../offline/ui";
import { AuthPhoto } from "../ui/AuthPhoto";
import { Button, Card, Chips, ErrorView, Field, LoadingView, Notice, Pill, Row, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { radius, space, useTheme } from "../ui/theme";
import { stageTone } from "./JobsScreen";
import { HoldToTalk, type TalkState } from "./parts/HoldToTalk";
import { JobChecklistCard, JobClockCard } from "./parts/JobWork";
import { PhotoButtons } from "./parts/PhotoPicker";

const STAGES: { value: JobPhotoStage; label: string }[] = [
	{ value: "before", label: "Before" },
	{ value: "during", label: "During" },
	{ value: "after", label: "After" },
	{ value: "issue", label: "Issue" },
	{ value: "delivery", label: "Delivery" },
];

/** Lane field (D-168): what the owner is told about voice notes. */
export const NOTE_WORDS = {
	check: "Check the words. Change anything that's wrong, then save the note.",
	offline: "Voice notes need your computer to hear them. Type the note instead; it's saved on this phone and sent later.",
	saved: "Note added to the job.",
	card: "A card number is never kept.",
} as const;

/** As built, a job note is "<event kind> <ISO time>": shown as "Job started · Fri, Dec 12, 9:00 a.m.". */
export function noteWords(note: string, tz: string): string {
	const m = /^(.*) (\d{4}-\d{2}-\d{2}T[\d:.]+Z)$/.exec(note);
	if (!m) return redactCards(note);
	const kind = m[1]!.trim();
	return `${kind ? kind[0]!.toUpperCase() + kind.slice(1) : "Event"} · ${formatWhen(m[2]!, tz)}`;
}

export default function JobScreen({ pick = pickPhoto }: { pick?: (source: "camera" | "library") => Promise<PickResult> }) {
	const { id } = useLocalSearchParams<{ id: string }>();
	const jobId = String(id ?? "");
	const t = useTheme();
	const router = useRouter();
	const tz = useBusinessTz();
	const field = useField();
	const r = useResource((x) => x.job(jobId), jobId);
	const notes = useResource((x) => x.jobNotes(jobId), jobId);
	const j = r.data;
	const [note, setNote] = useState("");
	const [source, setSource] = useState<NoteSource>("typed");
	const [voiceNote, setVoiceNote] = useState<string | null>(null);
	const [talk, setTalk] = useState<{ state: TalkState; seconds: number }>({ state: "idle", seconds: 0 });
	const [saving, setSaving] = useState(false);
	const noteCard = containsCardNumber(note);
	// The computer can't be reached (seen by the app's own calls, or this job came from the cache).
	const offline = field.net.reachable === false || cachedAt(j) !== undefined;
	const waitingNotes = field.items.filter((i) => i.kind === "job_note" && i.job_id === jobId);
	const waitingPhotos = field.items.filter((i) => i.kind === "job_photo" && i.job_id === jobId);
	const [photo, setPhoto] = useState<PhotoUpload | null>(null);
	const [preview, setPreview] = useState<string | null>(null);
	const [stage, setStage] = useState<JobPhotoStage>("during");
	const [caption, setCaption] = useState("");
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);
	const card = containsCardNumber(caption);

	const choose = async (source: "camera" | "library") => {
		setNotice(null);
		const got = await pick(source);
		if (!got.ok) {
			if (!got.cancelled) setNotice({ text: got.message, tone: "danger" });
			return;
		}
		setPhoto(got.photo);
		setPreview(got.preview);
	};

	const send = async () => {
		if (!photo) return;
		setBusy(true);
		setNotice(null);
		try {
			const out = await field.run({ kind: "job_photo", job_id: jobId, job_title: j?.title ?? "this job", stage, caption, photo });
			setNotice(out.sent ? { text: "Photo added to the job.", tone: "good" } : { text: QUEUED_WORDS, tone: "good" });
			setPhoto(null);
			setPreview(null);
			setCaption("");
			void r.refresh();
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
		} finally {
			setBusy(false);
		}
	};

	// The words heard come back here; nothing is saved until the owner reads them and taps Save.
	const heard = (words: string) => {
		setNote((prev) => (prev.trim() ? `${prev.trim()} ${words}` : words).slice(0, JOB_NOTE_MAX));
		setSource("voice");
		setVoiceNote(NOTE_WORDS.check);
	};

	const saveNote = async () => {
		const words = note.trim();
		if (!words || noteCard) return;
		setSaving(true);
		setNotice(null);
		try {
			const out = await field.run({ kind: "job_note", job_id: jobId, job_title: j?.title ?? "this job", text: words, source });
			setNote("");
			setSource("typed");
			setVoiceNote(null);
			setNotice(out.sent ? { text: NOTE_WORDS.saved, tone: "good" } : { text: QUEUED_WORDS, tone: "good" });
			if (out.sent) void notes.refresh();
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
		} finally {
			setSaving(false);
		}
	};

	return (
		<Screen>
			<ScreenHeader title={j?.title ?? "Job"} back subtitle={j?.contact ?? undefined} />
			<OfflineNote data={j} />
			<QueueBar />
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="job-notice" /> : null}
			{r.loading ? (
				<LoadingView />
			) : !j ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ paddingBottom: space.xxl }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
				>
					<View style={{ paddingHorizontal: space.l }}>
						<Card>
							<View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
								<Pill label={plainWord(j.stage)} tone={stageTone(j.stage)} />
								<Txt variant="title">{j.value ? formatMoney(j.value) : "Value not set yet"}</Txt>
							</View>
							<Txt muted>{j.address ?? "Address not set yet"}</Txt>
							<Txt muted>{j.next_date ? `Next: ${formatWhen(j.next_date, tz)}` : "No next date"}</Txt>
						</Card>
					</View>

					<JobClockCard jobId={j.id} jobTitle={j.title} offline={offline} />
					<JobChecklistCard jobId={j.id} jobTitle={j.title} offline={offline} />

					<SectionTitle>Your notes</SectionTitle>
					<View style={{ paddingHorizontal: space.l, gap: space.s }}>
						<Card>
							{waitingNotes.map((w) =>
								w.kind === "job_note" ? (
									<View key={w.key} style={{ gap: 2 }} testID={`job-note-waiting-${w.key}`}>
										<Txt>{redactCards(w.text)}</Txt>
										<Txt variant="tiny" muted>
											{w.state === "stopped" ? "Not sent: open the waiting list" : "Saved on this phone, waiting to send"}
										</Txt>
									</View>
								) : null,
							)}
							{(notes.data?.notes ?? []).map((n) => (
								<View key={n.id} style={{ gap: 2 }} testID={`job-note-${n.id}`}>
									<Txt>{redactCards(n.text)}</Txt>
									<Txt variant="tiny" muted>
										{`${n.source === "voice" ? "Said" : "Typed"} · ${formatWhen(n.at, tz)}`}
									</Txt>
								</View>
							))}
							{waitingNotes.length === 0 && (notes.data?.notes ?? []).length === 0 ? (
								<Txt muted>{notes.loading ? "Loading notes…" : notes.error && !notes.data ? "Notes can't be shown right now." : "No notes yet."}</Txt>
							) : null}
						</Card>
						<Field
							label="Add a note"
							value={note}
							onChangeText={(v) => {
								setNote(v);
								if (!v.trim()) {
									setSource("typed");
									setVoiceNote(null);
								}
							}}
							multiline
							maxLength={JOB_NOTE_MAX}
							placeholder={offline ? "Type the note" : "Type, or hold the mic and say it"}
							testID="job-note-input"
						/>
						{noteCard ? <Txt color={t.danger}>{NOTE_WORDS.card}</Txt> : null}
						{talk.state === "recording" ? (
							<Txt color={t.danger} testID="job-note-recording">{`Listening… ${talk.seconds}s. Let go when you're done.`}</Txt>
						) : talk.state === "hearing" ? (
							<Txt muted testID="job-note-hearing">
								Your computer is writing down what you said…
							</Txt>
						) : voiceNote ? (
							<Txt muted testID="job-note-voice-note">
								{voiceNote}
							</Txt>
						) : null}
						<View style={{ flexDirection: "row", gap: space.s, alignItems: "center" }}>
							{offline ? null : (
								<HoldToTalk
									onHeard={heard}
									onProblem={(m) => setVoiceNote(/reach your computer/i.test(m) ? NOTE_WORDS.offline : m)}
									onState={(state, seconds) => setTalk({ state, seconds })}
									testID="job-note-voice"
								/>
							)}
							<Button
								label={source === "voice" ? "Save these words" : "Save note"}
								icon="create-outline"
								onPress={() => void saveNote()}
								busy={saving}
								disabled={!note.trim() || noteCard || talk.state !== "idle"}
								style={{ flex: 1 }}
								testID="job-note-save"
							/>
						</View>
						{offline ? (
							<Txt variant="small" muted testID="job-note-offline">
								{NOTE_WORDS.offline}
							</Txt>
						) : null}
					</View>

					<SectionTitle>Job history</SectionTitle>
					<View style={{ paddingHorizontal: space.l }}>
						<Card>
							{j.notes.length === 0 ? (
								<Txt muted>Nothing recorded yet.</Txt>
							) : (
								j.notes.map((n, i) => <Txt key={`${i}_${n.slice(0, 8)}`}>• {noteWords(n, tz)}</Txt>)
							)}
						</Card>
					</View>

					<SectionTitle>Estimates</SectionTitle>
					<View style={{ paddingHorizontal: space.l }}>
						<Card style={{ padding: 0, gap: 0 }}>
							{j.estimates.length === 0 ? (
								<Txt muted style={{ padding: space.l }}>
									No estimates yet.
								</Txt>
							) : (
								j.estimates.map((e, n) => (
									<Row
										divider={n > 0}
										key={e.id}
										icon="document-text-outline"
										title={`Estimate ${e.number}`}
										detail={formatMoney(e.total)}
										right={<Pill label={plainWord(e.state)} tone={stageTone(e.state)} />}
										onPress={() => router.push(`/estimates/${encodeURIComponent(e.id)}` as never)}
									/>
								))
							)}
						</Card>
					</View>

					<SectionTitle>Invoices</SectionTitle>
					<View style={{ paddingHorizontal: space.l }}>
						<Card style={{ padding: 0, gap: 0 }}>
							{j.invoices.length === 0 ? (
								<Txt muted style={{ padding: space.l }}>
									No invoices yet.
								</Txt>
							) : (
								j.invoices.map((i, n) => (
									<Row
										divider={n > 0}
										key={i.id}
										icon="receipt-outline"
										title={`Invoice ${i.number} · ${formatMoney(i.total)}`}
										detail={
											i.balance.minor === 0 ? "Paid in full" : `Still owed ${formatMoney(i.balance)}${i.due_at ? ` · due ${formatDay(i.due_at, tz)}` : ""}`
										}
										right={<Pill label={plainWord(i.state)} tone={stageTone(i.state)} />}
										onPress={() => router.push(`/invoices/${encodeURIComponent(i.id)}` as never)}
									/>
								))
							)}
						</Card>
					</View>

					<SectionTitle>{`Photos (${j.photos.length})`}</SectionTitle>
					{waitingPhotos.length > 0 ? (
						<Txt variant="small" muted style={{ paddingHorizontal: space.l, marginBottom: space.s }} testID="job-photos-waiting">
							{waitingPhotos.length === 1
								? "1 more photo is saved on this phone, waiting to send."
								: `${waitingPhotos.length} more photos are saved on this phone, waiting to send.`}
						</Txt>
					) : null}
					<View style={styles.photos}>
						{j.photos.length === 0 ? (
							<Txt muted>No photos yet.</Txt>
						) : (
							j.photos.map((p) => (
								<View key={p.id} style={styles.photo}>
									<AuthPhoto
										owner="jobs"
										ownerId={j.id}
										photoId={p.id}
										label={`Photo: ${p.caption ?? "no caption"}, ${formatDay(p.at, tz)}`}
										style={styles.picture}
										testID={`job-photo-${p.id}`}
									/>
									<Txt variant="small" numberOfLines={1}>
										{p.caption ? redactCards(p.caption) : "No caption"}
									</Txt>
									<Txt variant="tiny" muted>
										{formatDay(p.at, tz)}
									</Txt>
								</View>
							))
						)}
					</View>

					<SectionTitle>Add a photo</SectionTitle>
					<View style={{ paddingHorizontal: space.l, gap: space.m }}>
						<PhotoButtons onPick={(src) => void choose(src)} preview={preview} busy={busy} />
						{photo ? (
							<>
								<Chips label="When" value={stage} onChange={setStage} options={STAGES} testID="job-photo-stage" />
								<Field
									label="Caption (optional)"
									value={caption}
									onChangeText={setCaption}
									placeholder="e.g. Tile in, grout tomorrow"
									maxLength={MAX_CAPTION}
									testID="job-photo-caption"
								/>
								{card ? <Txt color={t.danger}>A card number is never kept.</Txt> : null}
								<Button label="Add to this job" icon="cloud-upload-outline" onPress={() => void send()} busy={busy} disabled={card} testID="job-photo-send" />
							</>
						) : null}
					</View>
				</ScrollView>
			)}
		</Screen>
	);
}

const styles = StyleSheet.create({
	photos: { flexDirection: "row", flexWrap: "wrap", gap: space.s, paddingHorizontal: space.l },
	photo: { width: "31.5%", gap: 2 },
	picture: { width: "100%", aspectRatio: 1, borderRadius: radius.s },
});
