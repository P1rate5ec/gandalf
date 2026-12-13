import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { MAX_CAPTION } from "../api/client";
import type { JobPhotoStage, PhotoUpload } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { containsCardNumber, formatDay, formatMoney, formatWhen, plainWord, redactCards } from "../lib/format";
import { type PickResult, pickPhoto } from "../lib/photo";
import { refusalWords } from "../lib/refusals";
import { useSession } from "../session/SessionContext";
import { AuthPhoto } from "../ui/AuthPhoto";
import { Button, Card, Chips, ErrorView, Field, LoadingView, Notice, Pill, Row, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { radius, space, useTheme } from "../ui/theme";
import { stageTone } from "./JobsScreen";
import { PhotoButtons } from "./parts/PhotoPicker";

const STAGES: { value: JobPhotoStage; label: string }[] = [
	{ value: "before", label: "Before" },
	{ value: "during", label: "During" },
	{ value: "after", label: "After" },
	{ value: "issue", label: "Issue" },
	{ value: "delivery", label: "Delivery" },
];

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
	const { api } = useSession();
	const r = useResource((x) => x.job(jobId), jobId);
	const j = r.data;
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
			await api.addJobPhoto(jobId, photo, stage, caption);
			setNotice({ text: "Photo added to the job.", tone: "good" });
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

	return (
		<Screen>
			<ScreenHeader title={j?.title ?? "Job"} back subtitle={j?.contact ?? undefined} />
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="job-notice" /> : null}
			{r.loading ? (
				<LoadingView />
			) : !j ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ paddingBottom: space.xxl }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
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

					<SectionTitle>Notes</SectionTitle>
					<View style={{ paddingHorizontal: space.l }}>
						<Card>
							{j.notes.length === 0 ? <Txt muted>No notes yet.</Txt> : j.notes.map((n, i) => <Txt key={`${i}_${n.slice(0, 8)}`}>• {noteWords(n, tz)}</Txt>)}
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
										detail={i.balance.minor === 0 ? "Paid in full" : `Still owed ${formatMoney(i.balance)}${i.due_at ? ` · due ${formatDay(i.due_at, tz)}` : ""}`}
										right={<Pill label={plainWord(i.state)} tone={stageTone(i.state)} />}
										onPress={() => router.push(`/invoices/${encodeURIComponent(i.id)}` as never)}
									/>
								))
							)}
						</Card>
					</View>

					<SectionTitle>{`Photos (${j.photos.length})`}</SectionTitle>
					<View style={styles.photos}>
						{j.photos.length === 0 ? (
							<Txt muted>No photos yet.</Txt>
						) : (
							j.photos.map((p) => (
								<View key={p.id} style={styles.photo}>
									<AuthPhoto owner="jobs" ownerId={j.id} photoId={p.id} label={`Photo: ${p.caption ?? "no caption"}, ${formatDay(p.at, tz)}`} style={styles.picture} testID={`job-photo-${p.id}`} />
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
								<Field label="Caption (optional)" value={caption} onChangeText={setCaption} placeholder="e.g. Tile in, grout tomorrow" maxLength={MAX_CAPTION} testID="job-photo-caption" />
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
