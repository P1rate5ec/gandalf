import { useState } from "react";
import { FlatList, View } from "react-native";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { formatWhen } from "../lib/format";
import { useField } from "../offline/FieldContext";
import { labelOf, type QueuedAction } from "../offline/queue";
import { Button, Card, EmptyView, Notice, Pill, Screen, ScreenHeader, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";

// The changes saved on this phone while the computer couldn't be reached (lane field, D-168), in the
// order they will be sent. Sending stops at one the computer refused; the owner tries it again or
// removes it. Money and approvals are never here: they need the computer and Face ID at the time.

export const QUEUE_HELP =
	"These were saved on this phone while your computer couldn't be reached. They are sent in this order as soon as it answers. Payments, approvals and anything that needs Face ID are never saved for later.";

export default function QueueScreen() {
	const t = useTheme();
	const tz = useBusinessTz();
	const f = useField();
	const [busy, setBusy] = useState<string | null>(null);
	const [note, setNote] = useState<{ text: string; tone: "good" | "danger" | "plain" } | null>(null);

	const sendNow = async () => {
		setBusy("all");
		setNote(null);
		const out = await f.replay();
		setBusy(null);
		if (out === null) return;
		if (out.kind === "done") setNote({ text: out.sent === 1 ? "Sent." : `All ${out.sent} sent.`, tone: "good" });
		else if (out.kind === "offline") setNote({ text: "Still can't reach your computer. They stay saved here and are sent when it answers.", tone: "plain" });
		else setNote({ text: "The computer did not take one of them. It's marked below: try it again or remove it.", tone: "danger" });
	};

	const act = async (key: string, what: "retry" | "remove") => {
		setBusy(key);
		try {
			await (what === "retry" ? f.retry(key) : f.remove(key));
		} finally {
			setBusy(null);
		}
	};

	const row = (item: QueuedAction, n: number) => {
		const stopped = item.state === "stopped";
		return (
			<Card tone={stopped ? "danger" : "plain"}>
				<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
					<Pill label={`${n + 1}`} />
					<Pill label={stopped ? "Needs you" : "Waiting"} tone={stopped ? "danger" : "accent"} />
					<Pill label={`Saved ${formatWhen(item.queued_at, tz)}`} />
				</View>
				<Txt variant="heading">{labelOf(item)}</Txt>
				{stopped && item.problem ? (
					<Txt color={t.danger} testID={`queue-problem-${item.key}`}>
						{item.problem}
					</Txt>
				) : null}
				{stopped ? (
					<View style={{ flexDirection: "row", gap: space.s }}>
						<Button
							label="Try again"
							icon="refresh"
							onPress={() => void act(item.key, "retry")}
							busy={busy === item.key}
							style={{ flex: 1 }}
							testID={`queue-retry-${item.key}`}
						/>
						<Button
							label="Remove"
							kind="secondary"
							icon="trash-outline"
							onPress={() => void act(item.key, "remove")}
							disabled={busy === item.key}
							style={{ flex: 1 }}
							testID={`queue-remove-${item.key}`}
						/>
					</View>
				) : null}
			</Card>
		);
	};

	return (
		<Screen>
			<ScreenHeader title="Saved on this phone" back subtitle="Changes waiting for your computer" />
			{note ? <Notice text={note.text} tone={note.tone} testID="queue-notice" /> : null}
			<FlatList
				data={[...f.items]}
				keyExtractor={(i) => i.key}
				contentContainerStyle={{ padding: space.l, gap: space.s }}
				ListHeaderComponent={
					<View style={{ gap: space.s, marginBottom: space.s }}>
						<Txt muted>{QUEUE_HELP}</Txt>
						{f.items.length > 0 ? (
							<Button label="Send now" icon="cloud-upload-outline" onPress={() => void sendNow()} busy={busy === "all"} testID="queue-send" />
						) : null}
					</View>
				}
				ListEmptyComponent={<EmptyView title="Nothing waiting" detail="Everything you did has reached your computer." />}
				renderItem={({ item, index }) => row(item, index)}
			/>
		</Screen>
	);
}
