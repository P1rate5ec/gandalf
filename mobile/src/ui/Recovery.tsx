import { Component, type ErrorInfo, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { useTheme } from "./theme";

/*
 * When a screen breaks (D-159): a plain screen that says nothing was sent and offers to try again,
 * instead of a blank or red screen. What went wrong is never shown or kept: an error's text can
 * hold a customer's words or the computer's address. Built from React Native's own parts only, so
 * it still draws when the app's shared parts are what broke.
 */

export function RecoveryScreen({ onRetry }: { onRetry: () => void }) {
	const t = useTheme();
	return (
		<View
			style={{ flex: 1, backgroundColor: t.bg, padding: 24, justifyContent: "center", gap: 16 }}
			accessibilityRole="alert"
			testID="recovery-screen"
		>
			<Text accessibilityRole="header" style={{ color: t.text, fontSize: 22, fontWeight: "700" }}>
				Something went wrong on this screen
			</Text>
			<Text style={{ color: t.text, fontSize: 17, lineHeight: 24 }}>
				Nothing was sent or approved. Your data is safe on the computer. Try again; if it keeps happening, close the app and open it again.
			</Text>
			<Pressable
				onPress={onRetry}
				accessibilityRole="button"
				accessibilityLabel="Try again"
				testID="recovery-retry"
				style={({ pressed }) => ({
					minHeight: 52,
					borderRadius: 16,
					backgroundColor: t.primary,
					alignItems: "center",
					justifyContent: "center",
					opacity: pressed ? 0.8 : 1,
				})}
			>
				<Text style={{ color: t.onPrimary, fontSize: 17, fontWeight: "700" }}>Try again</Text>
			</Pressable>
		</View>
	);
}

/** Catches what the providers and the navigator throw (expo-router's ErrorBoundary covers routes). */
export class AppErrorBoundary extends Component<{ children: ReactNode }, { broken: boolean }> {
	state = { broken: false };

	static getDerivedStateFromError(): { broken: boolean } {
		return { broken: true };
	}

	componentDidCatch(_error: unknown, _info: ErrorInfo): void {
		// Deliberately nothing: no logging, no report (an error's text can hold private words).
	}

	render(): ReactNode {
		if (this.state.broken) return <RecoveryScreen onRetry={() => this.setState({ broken: false })} />;
		return this.props.children;
	}
}

/** expo-router's per-route boundary: export it from a layout as `ErrorBoundary`. */
export function RouteErrorBoundary({ retry }: { error: Error; retry: () => Promise<void> }) {
	return <RecoveryScreen onRetry={() => void retry()} />;
}
