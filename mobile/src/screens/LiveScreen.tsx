import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { isApiError } from "../api/client";
import { CHANNEL_WORDS, LIVE_LIST_POLL_MS, LIVE_OLD_COMPUTER, type LiveCallSummary } from "../api/livecalls";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { formatWhen } from "../lib/format";
import { useSession } from "../session/SessionContext";
import { Button, Card, EmptyView, ErrorView, LoadingView, Pill, Screen, ScreenHeader, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";

/** Who is on the line, in words: the contact's name, the number, or "Someone on the website". */
export function whoIsOn(c: Pick<LiveCallSummary, "contact" | "from" | "channel">): string {
	if (c.contact) return c.contact;
	if (c.from) return c.from;
	return c.channel === "web_chat" ? "Someone on the website" : "Unknown caller";
}

export function isOldComputer(e: unknown): boolean {
	return isApiError(e) && e.status === 404;
}

/**
 * Live now (D-165): the calls and chats the receptionist is in right now. Asks the computer every
 * few seconds while the screen is open, and not at all when it is not.
 */
export default function LiveScreen({ pollMs = LIVE_LIST_POLL_MS }: { pollMs?: number }) {
	const t = useTheme();
	const tz = useBusinessTz();
	const router = useRouter();
	const { api } = useSession();
	const [calls, setCalls] = useState<LiveCallSummary[] | null>(null);
	const [error, setError] = useState<unknown>(null);
	const [refreshing, setRefreshing] = useState(false);
	const alive = useRef(true);

	const load = useCallback(async () => {
		try {
			const res = await api.live();
			if (!alive.current) return;
			setCalls(res.calls);
			setError(null);
		} catch (e) {
			if (!alive.current) return;
			if (isApiError(e) && e.kind === "unpaired") return;
			setError(e);
		}
	}, [api]);

	useFocusEffect(
		useCallback(() => {
			alive.current = true;
			void load();
			const timer = setInterval(() => void load(), pollMs);
			return () => {
				alive.current = false;
				clearInterval(timer);
			};
		}, [load, pollMs]),
	);

	const refresh = async () => {
		setRefreshing(true);
		await load();
		setRefreshing(false);
	};

	return (
		<Screen>
			<ScreenHeader title="Live now" back subtitle="Calls and chats in progress" />
			{calls === null && error === null ? (
				<LoadingView />
			) : calls === null ? (
				isOldComputer(error) ? (
					<EmptyView icon="cloud-offline-outline" title="Not on this computer yet" detail={LIVE_OLD_COMPUTER} />
				) : (
					<ErrorView error={error} onRetry={refresh} />
				)
			) : (
				<ScrollView
					contentContainerStyle={{ padding: space.l, gap: space.m, paddingBottom: space.xxl }}
					refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.primary} />}
				>
					<Button
						label="Missed-call text-back"
						kind="secondary"
						icon="chatbubble-ellipses-outline"
						onPress={() => router.push("/text-back" as never)}
						testID="live-text-back"
					/>
					{calls.length === 0 ? (
						<EmptyView
							icon="call-outline"
							title="Nobody on the line"
							detail="When someone is on a call or chat with the receptionist, it shows here. You can read along and step in."
						/>
					) : (
						calls.map((c) => (
							<Card key={c.id}>
								<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
									<Pill label={CHANNEL_WORDS[c.channel]} tone="primary" />
									{c.urgent ? <Pill label="Urgent" tone="danger" /> : null}
									{c.simulated ? <Pill label="Simulated" tone="sim" /> : null}
									{c.taken_over ? <Pill label="You hold this chat" tone="accent" /> : null}
								</View>
								<Txt variant="heading">{whoIsOn(c)}</Txt>
								<Txt testID={`live-intent-${c.id}`}>{c.intent}</Txt>
								<Txt variant="small" muted>
									Started {formatWhen(c.started_at, tz)}
								</Txt>
								<Button
									label="Read along"
									icon="eye-outline"
									onPress={() => router.push(`/live/${encodeURIComponent(c.id)}` as never)}
									accessibilityLabel={`Read along: ${whoIsOn(c)}`}
									testID={`live-open-${c.id}`}
								/>
							</Card>
						))
					)}
				</ScrollView>
			)}
		</Screen>
	);
}
