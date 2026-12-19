import { useEffect, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Switch, View } from "react-native";
import {
	type EmojiUse,
	type Formality,
	listFromText,
	partWords,
	STYLE_PARTS,
	type StyleLength,
	type StyleOverrides,
	type StylePreview,
	type StyleView,
} from "../api/style";
import { useResource } from "../hooks/useResource";
import { refusalWords } from "../lib/refusals";
import { useSession } from "../session/SessionContext";
import { Button, Card, Chips, ConfirmSheet, ErrorView, Field, LoadingView, Notice, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { space, TAP, useTheme, webThumb } from "../ui/theme";

// react-native-web colours the "on" thumb itself; keep it white like the phones.

type Learned = "learned";
const LEARNED_CHIP = { value: "learned" as const, label: "Learned" };

/** The edit form's boxes, as typed. Empty is "use what was learned"; "none" is none. */
export type StyleForm = {
	greeting: string;
	sign_off: string;
	formality: Formality | Learned;
	length: StyleLength | Learned;
	emoji: EmojiUse | Learned;
	phrases: string;
	avoid: string;
};

export function formOf(o: StyleOverrides): StyleForm {
	const text = (v: string | null | undefined) => (v === undefined ? "" : v === null ? "none" : v);
	return {
		greeting: text(o.greeting),
		sign_off: text(o.sign_off),
		formality: o.formality ?? "learned",
		length: o.length ?? "learned",
		emoji: o.emoji ?? "learned",
		phrases: (o.phrases ?? []).join(", "),
		avoid: (o.avoid ?? []).join(", "),
	};
}

export function overridesOf(f: StyleForm): StyleOverrides {
	const out: StyleOverrides = {};
	const text = (v: string) => {
		const s = v.trim();
		return s === "" ? undefined : s.toLowerCase() === "none" ? null : s;
	};
	const greeting = text(f.greeting);
	if (greeting !== undefined) out.greeting = greeting;
	const signOff = text(f.sign_off);
	if (signOff !== undefined) out.sign_off = signOff;
	if (f.formality !== "learned") out.formality = f.formality;
	if (f.length !== "learned") out.length = f.length;
	if (f.emoji !== "learned") out.emoji = f.emoji;
	if (f.phrases.trim() !== "") out.phrases = listFromText(f.phrases);
	if (f.avoid.trim() !== "") out.avoid = listFromText(f.avoid);
	return out;
}

const EXAMPLE = "Your visit is on Tuesday at 9. Reply STOP to opt out.";

export default function StyleScreen() {
	const t = useTheme();
	const { api } = useSession();
	const r = useResource((x) => x.style());
	const [form, setForm] = useState<StyleForm | null>(null);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [tryText, setTryText] = useState(EXAMPLE);
	const [tried, setTried] = useState<StylePreview | null>(null);
	const [sample, setSample] = useState("");
	const [confirm, setConfirm] = useState(false);

	useEffect(() => {
		if (r.data && form === null) setForm(formOf(r.data.overrides));
	}, [r.data, form]);

	const act = async (name: string, work: () => Promise<StyleView>, good: string) => {
		setBusy(name);
		setNotice(null);
		try {
			const view = await work();
			r.setData(() => view);
			setForm(formOf(view.overrides));
			setNotice({ text: good, tone: "good" });
			return true;
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
			return false;
		} finally {
			setBusy(null);
		}
	};

	const tryIt = async () => {
		setBusy("try");
		setNotice(null);
		try {
			setTried(await api.previewStyle(tryText, "sms"));
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
		} finally {
			setBusy(null);
		}
	};

	const v = r.data;
	const count = v ? v.evidence.approved + v.evidence.edited + v.evidence.samples : 0;
	const set = (patch: Partial<StyleForm>) => setForm((f) => (f ? { ...f, ...patch } : f));

	return (
		<Screen>
			<ScreenHeader title="Your writing style" back subtitle="Drafts to customers, in your words" />
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="style-notice" /> : null}
			{r.loading ? (
				<LoadingView />
			) : !v || !form ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ paddingBottom: space.xxl }}
					keyboardShouldPersistTaps="handled"
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
				>
					<View style={{ paddingHorizontal: space.l, gap: space.s }}>
						<Card>
							<View style={styles.row}>
								<View style={{ flex: 1, gap: 2 }}>
									<Txt variant="heading">Use my style</Txt>
									<Txt variant="small" muted>
										{v.enabled
											? "Learning from the messages you approve or change, and putting your style on new drafts."
											: "Off: nothing is learned and no draft is changed."}
									</Txt>
								</View>
								<Switch
									value={v.enabled}
									onValueChange={(on) => void act("switch", () => api.switchStyle(on), on ? "Your style is on." : "Your style is off.")}
									disabled={busy !== null}
									trackColor={{ true: t.good, false: t.border }}
									thumbColor={t.thumb}
									{...webThumb(t)}
									accessibilityLabel={`Use my style, ${v.enabled ? "on" : "off"}`}
									testID="style-switch"
								/>
							</View>
							<Txt variant="small" muted testID="style-evidence">
								{`Learned from ${count} ${count === 1 ? "message" : "messages"}: ${v.evidence.approved} approved as written, ${v.evidence.edited} you changed, ${v.evidence.samples} pasted.${v.ready ? "" : ` It needs ${Math.max(0, 3 - count)} more before it says anything.`}`}
							</Txt>
							<Txt variant="small" muted>
								No message is kept, and no customer's name, number or address. Every draft still waits for your yes to its exact words.
							</Txt>
						</Card>
					</View>

					<SectionTitle>Your style</SectionTitle>
					<View style={{ paddingHorizontal: space.l }}>
						<Card style={{ padding: 0, gap: 0 }}>
							{STYLE_PARTS.map((p, i) => (
								<View
									key={p.key}
									style={[styles.part, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator }]}
									testID={`style-part-${p.key}`}
									accessible
									accessibilityLabel={`${p.title}: ${partWords(v.effective[p.key])}, ${v.overrides[p.key] !== undefined ? "set by you" : v.learned[p.key] !== undefined ? "learned" : "not learned yet"}`}
								>
									<Txt variant="small" muted>
										{p.title}
									</Txt>
									<Txt>{partWords(v.effective[p.key])}</Txt>
									<Txt variant="tiny" muted>
										{v.overrides[p.key] !== undefined ? "Set by you" : v.learned[p.key] !== undefined ? "Learned" : "Not learned yet"}
									</Txt>
								</View>
							))}
						</Card>
					</View>

					<SectionTitle>Change it</SectionTitle>
					<View style={{ paddingHorizontal: space.l, gap: space.m }}>
						<Field
							label="Greeting ({name} is the customer's first name; none for no greeting)"
							value={form.greeting}
							onChangeText={(s) => set({ greeting: s })}
							placeholder="Hi {name},"
							maxLength={40}
							autoCapitalize="none"
							testID="style-greeting"
						/>
						<Field
							label="Sign-off (none for no sign-off)"
							value={form.sign_off}
							onChangeText={(s) => set({ sign_off: s })}
							placeholder="Thanks, Bobby"
							maxLength={60}
							testID="style-sign-off"
						/>
						<Chips
							label="Tone"
							value={form.formality}
							onChange={(x) => set({ formality: x })}
							options={[LEARNED_CHIP, { value: "casual", label: "Casual" }, { value: "neutral", label: "Plain" }, { value: "formal", label: "Formal" }]}
							testID="style-tone"
						/>
						<Chips
							label="Length"
							value={form.length}
							onChange={(x) => set({ length: x })}
							options={[LEARNED_CHIP, { value: "short", label: "Short" }, { value: "medium", label: "Medium" }, { value: "long", label: "Long" }]}
							testID="style-length"
						/>
						<Chips
							label="Emoji"
							value={form.emoji}
							onChange={(x) => set({ emoji: x })}
							options={[LEARNED_CHIP, { value: "never", label: "Never" }, { value: "sometimes", label: "Sometimes" }, { value: "often", label: "Often" }]}
							testID="style-emoji"
						/>
						<Field
							label="Phrases you use, with commas between"
							value={form.phrases}
							onChangeText={(s) => set({ phrases: s })}
							placeholder="no worries, sounds good"
							testID="style-phrases"
						/>
						<Field
							label="Words you avoid, with commas between"
							value={form.avoid}
							onChangeText={(s) => set({ avoid: s })}
							placeholder="kindly, regarding"
							autoCapitalize="none"
							testID="style-avoid"
						/>
						<Txt variant="small" muted>
							Leave a box empty to use what was learned. No numbers, prices, addresses or links: a style is never where a fact comes from.
						</Txt>
						<Button
							label="Keep these settings"
							icon="checkmark-outline"
							busy={busy === "save"}
							disabled={busy !== null && busy !== "save"}
							onPress={() => void act("save", () => api.saveStyle(overridesOf(form)), "Your settings are kept.")}
							testID="style-save"
						/>
					</View>

					<SectionTitle>Try it</SectionTitle>
					<View style={{ paddingHorizontal: space.l, gap: space.m }}>
						<Field label="Words to try it on" value={tryText} onChangeText={setTryText} multiline maxLength={2000} testID="style-try-text" />
						<Button
							label="Show before and after"
							kind="secondary"
							icon="swap-horizontal-outline"
							busy={busy === "try"}
							disabled={tryText.trim() === "" || (busy !== null && busy !== "try")}
							onPress={() => void tryIt()}
							testID="style-try"
						/>
						{tried ? (
							<Card>
								<Txt variant="small" muted>
									Before
								</Txt>
								<Txt testID="style-before">{tried.before}</Txt>
								<Txt variant="small" muted>
									After
								</Txt>
								<Txt testID="style-after">{tried.after}</Txt>
								<Txt variant="small" muted>
									{tried.changes.length === 0 ? "No change." : tried.changes.map((c) => c.words).join("; ")}
									{tried.avoided.length > 0 ? `. Words you avoid in it: ${tried.avoided.join(", ")}.` : ""}
									{tried.enabled ? "" : " Your style is off, so drafts aren't changed yet."}
								</Txt>
							</Card>
						) : null}
					</View>

					<SectionTitle>Teach it</SectionTitle>
					<View style={{ paddingHorizontal: space.l, gap: space.m }}>
						<Field label="Paste a message you wrote to a customer" value={sample} onChangeText={setSample} multiline maxLength={2000} testID="style-sample" />
						<Txt variant="small" muted>
							Only its shape is kept: greeting, sign-off, tone, length and common phrases. Names, numbers, addresses and links are taken out first.
						</Txt>
						<Button
							label="Learn from this"
							kind="secondary"
							icon="school-outline"
							busy={busy === "sample"}
							disabled={sample.trim() === "" || (busy !== null && busy !== "sample")}
							onPress={() =>
								void act("sample", () => api.addStyleSample(sample), "Learned from it.").then((ok) => {
									if (ok) setSample("");
								})
							}
							testID="style-sample-send"
						/>
					</View>

					<SectionTitle>Start over</SectionTitle>
					<View style={{ paddingHorizontal: space.l }}>
						<Button label="Forget my style" kind="danger" icon="trash-outline" disabled={busy !== null} onPress={() => setConfirm(true)} testID="style-reset" />
					</View>
				</ScrollView>
			)}
			<ConfirmSheet
				visible={confirm}
				title="Forget your style?"
				detail="Everything learned and everything you set is forgotten. On or off stays as it is."
				confirmLabel="Forget it"
				danger
				busy={busy === "reset"}
				onCancel={() => setConfirm(false)}
				onConfirm={() => void act("reset", () => api.resetStyle(), "Your style is forgotten.").then(() => setConfirm(false))}
			/>
		</Screen>
	);
}

const styles = StyleSheet.create({
	row: { flexDirection: "row", alignItems: "center", gap: space.m, minHeight: TAP },
	part: { padding: space.l, gap: 2 },
});
