import { useRouter } from "expo-router";
import { useState } from "react";
import { FlatList, Pressable, RefreshControl } from "react-native";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { refusalWords } from "../lib/refusals";
import { useSession } from "../session/SessionContext";
import { Button, EmptyView, Loaded, Notice, Screen, ScreenHeader } from "../ui/components";
import { space, useTheme } from "../ui/theme";
import { AnswerCard } from "./QuotePreviewScreen";

/** New answers from customers' estimate links: acceptances and questions (contract "quotes", D-166). */
export default function QuoteAnswersScreen() {
	const router = useRouter();
	const t = useTheme();
	const tz = useBusinessTz();
	const { api } = useSession();
	const r = useResource((x) => x.quoteAnswers({ unseen: true }));
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);

	const markAll = async (ids: string[]) => {
		setProblem(null);
		setBusy(true);
		try {
			await api.markQuoteAnswersSeen(ids);
			await r.refresh();
		} catch (e) {
			setProblem(refusalWords(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Screen>
			<ScreenHeader title="Answers from customers" back />
			{problem ? <Notice text={problem} tone="danger" /> : null}
			<Loaded r={r}>
				{(d) => (
					<FlatList
						data={d.answers}
						keyExtractor={(a) => a.id}
						contentContainerStyle={{ padding: space.l, gap: space.s }}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
						ListEmptyComponent={
							<EmptyView
								icon="checkmark-done-outline"
								title="No new answers"
								detail="When a customer accepts an estimate or asks a question on its link, it shows here."
							/>
						}
						ListFooterComponent={
							d.answers.length > 0 ? (
								<Button
									label="Mark these as seen"
									kind="secondary"
									icon="checkmark-done-outline"
									busy={busy}
									onPress={() => void markAll(d.answers.map((a) => a.id).slice(0, 100))}
									testID="quote-answers-seen"
								/>
							) : undefined
						}
						renderItem={({ item: a }) => (
							<Pressable
								accessibilityRole="button"
								accessibilityHint="Opens the estimate"
								onPress={() => router.push(`/estimates/${encodeURIComponent(a.estimate_id)}` as never)}
							>
								<AnswerCard a={a} tz={tz} />
							</Pressable>
						)}
					/>
				)}
			</Loaded>
		</Screen>
	);
}
