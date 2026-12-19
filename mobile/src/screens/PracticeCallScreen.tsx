import { useEffect, useRef, useState } from "react";
import { ScrollView, View } from "react-native";
import type { PracticeCall } from "../api/onboard";
import { useResource } from "../hooks/useResource";
import { refusalWords } from "../lib/refusals";
import { useSession } from "../session/SessionContext";
import { Button, Card, ErrorView, LoadingView, Notice, Pill, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";

// More > Setup > Practice call (D-164). The computer runs a scripted practice conversation with the
// receptionist against the business file as it is now, and the phone shows it line by line. It is
// a simulation: no call is made, nothing reaches a phone line or a customer.

/** Milliseconds between lines as they are shown. */
export const LINE_MS = 900;

export default function PracticeCallScreen() {
	const t = useTheme();
	const { api } = useSession();
	const r = useResource((x) => x.practiceQuestions());
	const [busy, setBusy] = useState<string | null>(null);
	const [call, setCall] = useState<PracticeCall | null>(null);
	const [shown, setShown] = useState(0);
	const [error, setError] = useState<string | null>(null);
	const timer = useRef<ReturnType<typeof setInterval> | null>(null);

	useEffect(
		() => () => {
			if (timer.current) clearInterval(timer.current);
		},
		[],
	);

	const start = async (name: string) => {
		setBusy(name);
		setError(null);
		setCall(null);
		setShown(0);
		if (timer.current) clearInterval(timer.current);
		try {
			const got = await api.practiceCall(name);
			setCall(got);
			setShown(1);
			timer.current = setInterval(() => {
				setShown((n) => {
					if (n >= got.lines.length) {
						if (timer.current) clearInterval(timer.current);
						return n;
					}
					return n + 1;
				});
			}, LINE_MS);
		} catch (e) {
			setError(refusalWords(e));
		} finally {
			setBusy(null);
		}
	};

	const v = r.data;
	const lines = call ? call.lines.slice(0, shown) : [];
	const done = call !== null && shown >= call.lines.length;
	return (
		<Screen>
			<ScreenHeader title="Practice call" back subtitle="Hear how Gandalf answers, with no call made" />
			<View style={{ paddingHorizontal: space.l, paddingBottom: space.s }}>
				<View
					accessible
					accessibilityRole="text"
					accessibilityLabel="Practice only. A simulation: no call is made."
					style={{ flexDirection: "row", gap: space.s, alignItems: "center" }}
					testID="practice-label"
				>
					<Pill label="PRACTICE" tone="sim" />
					<Txt variant="small" muted>
						A simulation: no call is made.
					</Txt>
				</View>
			</View>
			{error ? <Notice text={error} tone="danger" testID="practice-error" /> : null}
			{r.loading ? (
				<LoadingView />
			) : !v ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView contentContainerStyle={{ paddingBottom: space.xxl }}>
					{!v.on ? (
						<View style={{ paddingHorizontal: space.l }}>
							<Card>
								<Txt variant="heading">Not set up on your computer</Txt>
								<Txt variant="small" muted>
									Practice calls need the business file named on the computer. Bobby sets it.
								</Txt>
							</Card>
						</View>
					) : (
						<>
							<SectionTitle>Ask as a caller would</SectionTitle>
							<View style={{ paddingHorizontal: space.l, gap: space.s }}>
								{v.questions.map((q) => (
									<Button
										key={q.name}
										label={q.question}
										kind="secondary"
										busy={busy === q.name}
										disabled={busy !== null}
										onPress={() => void start(q.name)}
										testID={`practice-ask-${q.name}`}
									/>
								))}
							</View>
						</>
					)}
					{call ? (
						<>
							<SectionTitle>{call.question}</SectionTitle>
							<View style={{ paddingHorizontal: space.l, gap: space.s }} accessibilityLiveRegion="polite" testID="practice-transcript">
								{lines.map((l, i) => {
									const mine = l.who === "caller";
									return (
										<View
											key={`${i}-${l.who}`}
											accessible
											accessibilityLabel={`${mine ? "Caller" : "Receptionist"}: ${l.text}`}
											style={{
												alignSelf: mine ? "flex-end" : "flex-start",
												maxWidth: "85%",
												backgroundColor: mine ? t.primarySoft : t.cardAlt,
												borderRadius: 14,
												padding: space.m,
											}}
											testID={`practice-line-${i}`}
										>
											<Txt variant="tiny" muted>
												{mine ? "Caller (practice)" : "Receptionist"}
											</Txt>
											<Txt>{l.text}</Txt>
										</View>
									);
								})}
								{!done ? <Button label="Show all" kind="ghost" onPress={() => setShown(call.lines.length)} testID="practice-show-all" /> : null}
								{done ? (
									<Txt variant="small" muted testID="practice-note">
										{call.note}
									</Txt>
								) : null}
							</View>
						</>
					) : null}
				</ScrollView>
			)}
		</Screen>
	);
}
