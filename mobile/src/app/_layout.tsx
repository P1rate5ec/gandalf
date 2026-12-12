import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { LiveProvider } from "../session/LiveContext";
import { SessionProvider, useSession } from "../session/SessionContext";
import { LoadingView, Screen } from "../ui/components";
import { DARK, LIGHT, useTheme } from "../ui/theme";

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
				<Stack.Screen name="(tabs)" />
				<Stack.Screen name="thread/[contactId]" />
				<Stack.Screen name="jobs/index" />
				<Stack.Screen name="jobs/[id]" />
				<Stack.Screen name="money" />
				<Stack.Screen name="stock" />
				<Stack.Screen name="automations" />
				<Stack.Screen name="settings" />
			</Stack.Protected>
			<Stack.Protected guard={!paired}>
				<Stack.Screen name="pair" />
			</Stack.Protected>
		</Stack>
	);
}

export default function RootLayout() {
	const t = useTheme();
	const navTheme = t.scheme === "dark" ? DarkTheme : DefaultTheme;
	const p = t.scheme === "dark" ? DARK : LIGHT;
	return (
		<SafeAreaProvider>
			<ThemeProvider value={{ ...navTheme, colors: { ...navTheme.colors, background: p.bg, card: p.card, text: p.text, primary: p.primary, border: p.border } }}>
				<SessionProvider>
					<LiveProvider>
						<StatusBar style={t.scheme === "dark" ? "light" : "dark"} />
						<Navigator />
					</LiveProvider>
				</SessionProvider>
			</ThemeProvider>
		</SafeAreaProvider>
	);
}
