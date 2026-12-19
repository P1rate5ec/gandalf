import { useRouter } from "expo-router";
import { useState } from "react";
import { FlatList, RefreshControl, View } from "react-native";
import type { OwnerAlert } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatWhen, plainWord } from "../lib/format";
import { refusalWords } from "../lib/refusals";
import { QUEUED_WORDS, useField } from "../offline/FieldContext";
import { stillKept } from "../offline/offlineApi";
import { OfflineNote, QueueBar } from "../offline/ui";
import { Button, Card, EmptyView, Loaded, Notice, Pill, Screen, ScreenHeader, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";

export default function AlertsScreen() {
	const t = useTheme();
	const tz = useBusinessTz();
	const router = useRouter();
	const field = useField();
	const r = useResource((x) => x.alerts());
	const [busy, setBusy] = useState<string | null>(null);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);

	const ack = async (a: OwnerAlert) => {
		setBusy(a.id);
		setNotice(null);
		try {
			const out = await field.run({ kind: "alert_ack", alert_id: a.id });
			const at = new Date().toISOString();
			r.setData((prev) =>
				prev ? stillKept(prev, { alerts: prev.alerts.map((x) => (x.id === a.id ? { ...x, acknowledged_at: x.acknowledged_at ?? at } : x)) }) : prev,
			);
			const first = out.sent ? (out.result as { first?: boolean }).first !== false : true;
			setNotice({ text: !out.sent ? `${QUEUED_WORDS} Marked as seen here.` : first ? "Marked as seen." : "It was already marked as seen.", tone: "good" });
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
		} finally {
			setBusy(null);
		}
	};

	return (
		<Screen>
			<ScreenHeader title="Alerts" back subtitle="Urgent calls and other things Gandalf flagged for you" />
			<OfflineNote data={r.data} />
			<QueueBar />
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="alerts-notice" /> : null}
			<Loaded r={r}>
				{(d) => (
					<FlatList
						data={[...d.alerts].sort((a, b) => Number(a.acknowledged_at !== null) - Number(b.acknowledged_at !== null))}
						keyExtractor={(a) => a.id}
						contentContainerStyle={{ padding: space.l, gap: space.s }}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
						ListEmptyComponent={<EmptyView title="No alerts" />}
						renderItem={({ item: a }) => {
							const seen = a.acknowledged_at !== null;
							return (
								<Card tone={seen ? "plain" : "accent"} style={{ opacity: seen ? 0.75 : 1 }}>
									<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
										<Pill label={plainWord(a.kind)} tone="danger" />
										<Pill label={seen ? "Seen" : "Not seen yet"} tone={seen ? "good" : "accent"} />
									</View>
									<Txt variant="heading">{formatWhen(a.at, tz)}</Txt>
									<Txt variant="small" muted>
										{seen
											? `You marked it seen ${formatWhen(a.acknowledged_at!, tz)}.`
											: "Queued on the computer. Gandalf doesn't text or call you about it by itself yet."}
									</Txt>
									<View style={{ flexDirection: "row", gap: space.s }}>
										{a.call_id ? (
											<Button
												label="The call"
												kind="secondary"
												icon="call-outline"
												onPress={() => router.push(`/calls/${encodeURIComponent(a.call_id!)}` as never)}
												style={{ flex: 1 }}
											/>
										) : null}
										{!seen ? (
											<Button label="Seen it" icon="eye-outline" onPress={() => void ack(a)} busy={busy === a.id} style={{ flex: 1 }} testID={`ack-${a.id}`} />
										) : null}
									</View>
								</Card>
							);
						}}
					/>
				)}
			</Loaded>
		</Screen>
	);
}
