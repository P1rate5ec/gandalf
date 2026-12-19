import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { FieldProvider } from "../offline/FieldContext";
import { ChatProvider } from "../session/ChatContext";
import { LiveProvider } from "../session/LiveContext";
import { PushRouter } from "../session/PushRouter";
import { SessionProvider, useSession } from "../session/SessionContext";
import { LoadingView, Screen } from "../ui/components";
import { DrawerProvider } from "../ui/Drawer";
import { primeReduceMotion } from "../ui/motion";
import { AppErrorBoundary, RouteErrorBoundary } from "../ui/Recovery";
import { DARK, LIGHT, useTheme } from "../ui/theme";

// Ask the phone about Reduce Motion before the first screen draws (D-171): until it answers, nothing moves.
void primeReduceMotion();

function Navigator() {
	const { status } = useSession();
	const t = useTheme();
	if (status === "loading") {
		return (
			<Screen>
				<LoadingView label="Opening Gandalf…" />
			</Screen>
		);
	}
	const paired = status === "paired";
	return (
		<Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }}>
			<Stack.Protected guard={paired}>
				<Stack.Screen name="index" />
				<Stack.Screen name="ask" />
				<Stack.Screen name="today" />
				<Stack.Screen name="inbox" />
				<Stack.Screen name="approve" />
				<Stack.Screen name="more" />
				<Stack.Screen name="thread/[contactId]" />
				<Stack.Screen name="jobs/index" />
				<Stack.Screen name="jobs/[id]" />
				<Stack.Screen name="money" />
				<Stack.Screen name="stock/index" />
				<Stack.Screen name="stock/[id]" />
				<Stack.Screen name="stock/intake" />
				<Stack.Screen name="stock/requests" />
				<Stack.Screen name="calls/index" />
				<Stack.Screen name="calls/[id]" />
				<Stack.Screen name="contacts/index" />
				<Stack.Screen name="contacts/[id]" />
				<Stack.Screen name="estimates/index" />
				<Stack.Screen name="estimates/[id]" />
				<Stack.Screen name="quotes/new" />
				<Stack.Screen name="quotes/answers" />
				<Stack.Screen name="quotes/preview/[id]" />
				<Stack.Screen name="invoices/index" />
				<Stack.Screen name="invoices/[id]" />
				<Stack.Screen name="leads" />
				<Stack.Screen name="appointments" />
				<Stack.Screen name="tasks" />
				<Stack.Screen name="unanswered" />
				<Stack.Screen name="alerts" />
				<Stack.Screen name="automations" />
				<Stack.Screen name="settings" />
				<Stack.Screen name="setup/index" />
				<Stack.Screen name="setup/import" />
				<Stack.Screen name="setup/practice" />
				<Stack.Screen name="reviews" />
				<Stack.Screen name="reports" />
				<Stack.Screen name="usage" />
				<Stack.Screen name="queue" />
				<Stack.Screen name="live/index" />
				<Stack.Screen name="live/[id]" />
				<Stack.Screen name="text-back" />
				<Stack.Screen name="style" />
				<Stack.Screen name="connections" />
				<Stack.Screen name="routines/index" />
				<Stack.Screen name="routines/[id]" />
			</Stack.Protected>
			<Stack.Protected guard={!paired}>
				<Stack.Screen name="pair" />
			</Stack.Protected>
		</Stack>
	);
}

/** A screen that throws shows the recovery screen, not a blank one (D-159). */
export const ErrorBoundary = RouteErrorBoundary;

export default function RootLayout() {
	const t = useTheme();
	const navTheme = t.scheme === "dark" ? DarkTheme : DefaultTheme;
	const p = t.scheme === "dark" ? DARK : LIGHT;
	return (
		<SafeAreaProvider>
			<AppErrorBoundary>
				<ThemeProvider
					value={{ ...navTheme, colors: { ...navTheme.colors, background: p.bg, card: p.card, text: p.text, primary: p.primary, border: p.border } }}
				>
					<SessionProvider>
						<LiveProvider>
							<ChatProvider>
								<DrawerProvider>
									<FieldProvider>
										<StatusBar style={t.scheme === "dark" ? "light" : "dark"} />
										<Navigator />
										<PushRouter />
									</FieldProvider>
								</DrawerProvider>
							</ChatProvider>
						</LiveProvider>
					</SessionProvider>
				</ThemeProvider>
			</AppErrorBoundary>
		</SafeAreaProvider>
	);
}
