import { useRouter } from "expo-router";
import { useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, View } from "react-native";
import type { PhotoUpload } from "../api/types";
import { containsCardNumber } from "../lib/format";
import { type PickResult, pickPhoto } from "../lib/photo";
import { refusalWords } from "../lib/refusals";
import { QUEUED_WORDS, useField } from "../offline/FieldContext";
import { Button, Card, Field, Notice, Screen, ScreenHeader, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";
import { PhotoButtons } from "./parts/PhotoPicker";

export default function StockIntakeScreen({ pick = pickPhoto }: { pick?: (source: "camera" | "library") => Promise<PickResult> }) {
	const t = useTheme();
	const router = useRouter();
	const field = useField();
	const [photo, setPhoto] = useState<PhotoUpload | null>(null);
	const [preview, setPreview] = useState<string | null>(null);
	const [words, setWords] = useState("");
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);
	const [made, setMade] = useState<string | null>(null);
	const card = containsCardNumber(words);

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
			// Lane field (D-168): taken in now, or saved on the phone and sent when the computer answers.
			const out = await field.run({ kind: "stock_intake", words: words.trim(), photo });
			if (out.sent) {
				const r = out.result as { item_id: string; note: string };
				setMade(r.item_id);
				setNotice({ text: `Added as a proposal. ${r.note}`, tone: "good" });
			} else setNotice({ text: QUEUED_WORDS, tone: "good" });
			setPhoto(null);
			setPreview(null);
			setWords("");
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
		} finally {
			setBusy(false);
		}
	};

	return (
		<Screen>
			<ScreenHeader title="Add stock" back subtitle="One photo and a few words" />
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="intake-notice" /> : null}
			<KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
				<ScrollView contentContainerStyle={{ padding: space.l, gap: space.l, paddingBottom: space.xxl }} keyboardShouldPersistTaps="handled">
					<PhotoButtons onPick={(src) => void choose(src)} preview={preview} />
					<Field
						label="What is it?"
						value={words}
						onChangeText={setWords}
						placeholder="e.g. 10 boxes of oak flooring, unopened"
						multiline
						maxLength={2000}
						testID="intake-words"
					/>
					{card ? <Txt color={t.danger}>A card number is never kept.</Txt> : null}
					<Button label="Add to stock" icon="cloud-upload-outline" onPress={() => void send()} busy={busy} disabled={!photo || card} testID="intake-send" />
					{made ? (
						<Button
							label="Open the new item"
							kind="secondary"
							icon="cube-outline"
							onPress={() => router.push(`/stock/${encodeURIComponent(made)}` as never)}
							testID="intake-open"
						/>
					) : null}
					<Card>
						<Txt variant="small" muted>
							Gandalf makes a proposal from the photo and your words. It reaches the catalogue, and buyers, only when you confirm its facts on the computer.
						</Txt>
					</Card>
					<View />
				</ScrollView>
			</KeyboardAvoidingView>
		</Screen>
	);
}
