import { useRouter } from "expo-router";
import { useState } from "react";
import { FlatList, RefreshControl, View } from "react-native";
import type { Task } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import type { BiometricResult } from "../lib/biometric";
import { formatShort, plainWord, redactCards } from "../lib/format";
import { useFaceId } from "../lib/guard";
import { refusalWords } from "../lib/refusals";
import { useSession } from "../session/SessionContext";
import { Button, Card, EmptyView, Loaded, Notice, Pill, Screen, ScreenHeader, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";
import { statusTone } from "./LeadsScreen";

export const isOpen = (t: Task) => t.status === "open" || t.status === "in_progress";

export default function TasksScreen({ confirm }: { confirm?: (p: string) => Promise<BiometricResult> }) {
	const t = useTheme();
	const tz = useBusinessTz();
	const router = useRouter();
	const { api } = useSession();
	const face = useFaceId(confirm);
	const r = useResource((x) => x.tasks());
	const [busy, setBusy] = useState<string | null>(null);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);

	const close = async (task: Task) => {
		setNotice(null);
		// Closing an urgent task says the owner dealt with an emergency: Face ID first (contract v2).
		if (task.kind === "urgent") {
			const b = await face.check(`Close urgent task: ${task.title}`);
			if (!b.ok) return setNotice({ text: b.message, tone: "danger" });
		}
		setBusy(task.id);
		try {
			await api.closeTask(task.id);
			r.setData((prev) => (prev ? { tasks: prev.tasks.map((x) => (x.id === task.id ? { ...x, status: "done" } : x)) } : prev));
			setNotice({ text: `Closed: ${task.title}`, tone: "good" });
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
			void r.refresh();
		} finally {
			setBusy(null);
		}
	};

	return (
		<Screen>
			<ScreenHeader title="Tasks" back subtitle="Callbacks and things to do, open first" />
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="tasks-notice" /> : null}
			<Loaded r={r}>
				{(d) => (
					<FlatList
						data={d.tasks}
						keyExtractor={(x) => x.id}
						contentContainerStyle={{ padding: space.l, gap: space.s }}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
						ListEmptyComponent={<EmptyView title="No tasks" detail="Callbacks and to-dos from calls show up here." />}
						renderItem={({ item: task }) => {
							const open = isOpen(task);
							return (
								<Card tone={task.kind === "urgent" && open ? "accent" : "plain"} style={{ opacity: open ? 1 : 0.7 }}>
									<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
										<Pill label={plainWord(task.kind)} tone={task.kind === "urgent" ? "danger" : "primary"} />
										<Pill label={plainWord(task.status)} tone={statusTone(task.status)} />
										<Pill label={formatShort(task.created_at, tz)} />
									</View>
									<Txt variant="heading">{task.title}</Txt>
									{task.body ? <Txt muted>{redactCards(task.body)}</Txt> : null}
									{open ? (
										<View style={{ flexDirection: "row", gap: space.s }}>
											{task.call_id ? (
												<Button label="The call" kind="secondary" icon="call-outline" onPress={() => router.push(`/calls/${encodeURIComponent(task.call_id!)}` as never)} style={{ flex: 1 }} />
											) : null}
											<Button
												label="Done"
												kind="good"
												icon={task.kind === "urgent" ? "scan" : "checkmark"}
												onPress={() => void close(task)}
												busy={busy === task.id}
												style={{ flex: 1 }}
												accessibilityLabel={`Close task: ${task.title}`}
												testID={`close-${task.id}`}
											/>
										</View>
									) : null}
								</Card>
							);
						}}
					/>
				)}
			</Loaded>
			{face.sheet}
		</Screen>
	);
}
