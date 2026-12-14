import { render } from "@testing-library/react-native";
import type { ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { MockGandalf } from "../api/mock";
import type { GandalfApi } from "../api/types";
import { FieldProvider } from "../offline/FieldContext";
import type { OfflineKit } from "../offline/kit";
import { ChatProvider } from "../session/ChatContext";
import { LiveProvider } from "../session/LiveContext";
import { SessionProvider } from "../session/SessionContext";

export const router = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true };
export let params: Record<string, string> = {};
export function setParams(p: Record<string, string>) {
	params = p;
}

export const PAIRING = { baseUrl: "https://office.example/m/v1", token: "t", deviceId: "d1" };

export async function renderScreen(ui: ReactElement, api: GandalfApi = new MockGandalf({ delayMs: 0 }), offline?: OfflineKit) {
	return {
		api,
		...(await render(
			<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 393, height: 852 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
				<SessionProvider api={api} initialPairing={PAIRING} mock={false} {...(offline ? { offline } : {})}>
					<LiveProvider pollMs={60_000}>
						<FieldProvider everyMs={60_000}>
							<ChatProvider>{ui}</ChatProvider>
						</FieldProvider>
					</LiveProvider>
				</SessionProvider>
			</SafeAreaProvider>,
		)),
	};
}
