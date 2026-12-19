import { useRouter } from "expo-router";
import { RefreshControl, ScrollView, View } from "react-native";
import { type SetupStep, STATE_WORDS, stepHref } from "../api/onboard";
import { useResource } from "../hooks/useResource";
import { Button, Card, ErrorView, LoadingView, Pill, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";

// More > Setup (D-164): what Gandalf needs before it answers calls. Each step is done only on
// what the computer observed; a step it can't read says "Not known", never "Done".

const TONE: Record<SetupStep["state"], "good" | "accent" | "plain"> = { done: "good", todo: "accent", unknown: "plain" };

export default function SetupScreen() {
	const t = useTheme();
	const router = useRouter();
	const r = useResource((x) => x.setup());
	const v = r.data;
	return (
		<Screen>
			<ScreenHeader title="Setup" back subtitle="What Gandalf needs before it answers your calls" />
			{r.loading ? (
				<LoadingView />
			) : !v ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ paddingBottom: space.xxl }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
				>
					<View style={{ paddingHorizontal: space.l, gap: space.s }}>
						<Card>
							<Txt variant="heading" testID="setup-progress" accessibilityRole="header">
								{v.complete ? "Setup is complete" : `${v.done} of ${v.total} steps done`}
							</Txt>
							<Txt variant="small" muted>
								Facts come only from what you accept. Anything not set up is said to callers as "someone will follow up".
							</Txt>
						</Card>
						<Button label="Import from my website" icon="globe-outline" onPress={() => router.push("/setup/import")} testID="setup-import" />
						<Button label="Practice call" kind="secondary" icon="chatbubbles-outline" onPress={() => router.push("/setup/practice")} testID="setup-practice" />
					</View>
					<SectionTitle>Steps</SectionTitle>
					<View style={{ paddingHorizontal: space.l, gap: space.s }}>
						{v.steps.map((s) => {
							const href = s.state === "done" ? null : stepHref(s.action);
							return (
								<Card key={s.key}>
									<View
										style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.s }}
										accessible
										accessibilityLabel={`${s.title}${s.optional ? ", optional" : ""}: ${STATE_WORDS[s.state]}. ${s.detail}`}
										testID={`setup-step-${s.key}`}
									>
										<Txt variant="heading" style={{ flexShrink: 1 }}>
											{s.title}
											{s.optional ? " (optional)" : ""}
										</Txt>
										<Pill label={STATE_WORDS[s.state]} tone={TONE[s.state]} />
									</View>
									<Txt variant="small" muted>
										{s.detail}
									</Txt>
									{href ? (
										<Button
											label="Go there"
											kind="ghost"
											icon="arrow-forward-outline"
											onPress={() => router.push(href as never)}
											testID={`setup-go-${s.key}`}
										/>
									) : null}
								</Card>
							);
						})}
					</View>
				</ScrollView>
			)}
		</Screen>
	);
}
