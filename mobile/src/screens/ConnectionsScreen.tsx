import { useState } from "react";
import { Platform, RefreshControl, ScrollView, StyleSheet, Switch, View } from "react-native";
import type { Connection, ConnectionState, ConnectionsList, QuickBooksInvoice } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import type { BiometricResult } from "../lib/biometric";
import { formatMoney, formatWhen } from "../lib/format";
import { useAct } from "../lib/guard";
import { refusalWords } from "../lib/refusals";
import { useSession } from "../session/SessionContext";
import { Button, Card, ErrorView, LoadingView, Notice, Pill, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { space, TAP, useTheme, webThumb } from "../ui/theme";

// react-native-web colours the "on" thumb itself; keep it white like the phones.

/** The words and tone of each state; the words always say it, the colour only repeats it. */
export const STATE_WORDS: Record<ConnectionState, { label: string; tone: "plain" | "good" | "accent" | "danger" }> = {
	not_connected: { label: "Not connected", tone: "plain" },
	off: { label: "Off", tone: "accent" },
	on: { label: "On", tone: "good" },
	needs_reconnect: { label: "Connect again", tone: "danger" },
};

type Data = { list: ConnectionsList; invoices: QuickBooksInvoice[] };

/**
 * More > Connections (D-157): Gmail, Google Calendar, QuickBooks and Google reviews (D-167), each switchable, narrowed to the
 * uses the owner picks, and disconnectable. Connecting happens on the computer; the phone shows how.
 */
export default function ConnectionsScreen({ confirm }: { confirm?: (p: string) => Promise<BiometricResult> }) {
	const t = useTheme();
	const tz = useBusinessTz();
	const { api } = useSession();
	const r = useResource<Data>(async (x) => {
		const list = await x.connections();
		const qb = list.connections.find((c) => c.name === "quickbooks");
		const invoices = qb && qb.state !== "not_connected" ? (await x.quickBooksInvoices()).invoices : [];
		return { list, invoices };
	});
	const act = useAct({ confirm, onDone: () => void r.refresh() });
	const [busy, setBusy] = useState<string | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const [result, setResult] = useState<string | null>(null);

	const replace = (c: Connection) =>
		r.setData((prev) => (prev ? { ...prev, list: { ...prev.list, connections: prev.list.connections.map((x) => (x.name === c.name ? c : x)) } } : prev));

	const run = async (key: string, fn: () => Promise<Connection>) => {
		setBusy(key);
		setProblem(null);
		setResult(null);
		try {
			replace(await fn());
		} catch (e) {
			setProblem(refusalWords(e));
		} finally {
			setBusy(null);
		}
	};

	const flip = (c: Connection, on: boolean) => run(`${c.name}:switch`, () => api.switchConnection(c.name, on));
	const flipUse = (c: Connection, key: string, on: boolean) =>
		run(`${c.name}:${key}`, () =>
			api.setConnectionUses(
				c.name,
				c.uses.filter((u) => (u.key === key ? on : u.on)).map((u) => u.key),
			),
		);
	const readNow = async (c: Connection) => {
		setBusy(`${c.name}:sync`);
		setProblem(null);
		setResult(null);
		try {
			const res = await api.syncConnection(c.name);
			replace(res.connection);
			setResult(`${c.title}: ${res.note}`);
		} catch (e) {
			setProblem(refusalWords(e));
		} finally {
			setBusy(null);
		}
	};
	const disconnect = (c: Connection) =>
		act.ask({
			title: `Disconnect ${c.title}?`,
			detail:
				c.name === "quickbooks"
					? `Gandalf's access is taken back at Intuit, and what was read through it is deleted from the computer. To use it again, connect it on the computer: ${c.connect_command}`
					: `What was read through it is deleted from the computer. Gmail and Google Calendar share one Google permission with Google reviews: while another of them is connected, Google is not told, so the others keep working; the last of them to go ends Google's permission. To use it again, connect it on the computer: ${c.connect_command}`,
			confirmLabel: "Disconnect",
			faceId: true,
			danger: true,
			run: async () => (await api.disconnectConnection(c.name)).note,
		});

	return (
		<Screen>
			<ScreenHeader title="Connections" back subtitle="You choose what Gandalf can see" />
			{problem ? (
				<View style={[styles.problem, { backgroundColor: t.dangerSoft }]} accessibilityRole="alert">
					<Txt color={t.danger}>{problem}</Txt>
				</View>
			) : null}
			{result ? <Notice text={result} tone="good" testID="connections-result" /> : null}
			{act.notice ? <Notice text={act.notice.text} tone={act.notice.tone} testID="connections-notice" /> : null}
			{r.loading ? (
				<LoadingView />
			) : !r.data ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ paddingBottom: space.xxl, gap: space.m }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
				>
					<View style={{ paddingHorizontal: space.l }}>
						<Txt variant="small" muted testID="connections-how">
							{r.data.list.how_to_connect}
						</Txt>
					</View>
					{r.data.list.connections.map((c) => {
						const state = STATE_WORDS[c.state];
						const live = c.state !== "not_connected";
						return (
							<View key={c.name} style={{ paddingHorizontal: space.l }}>
								<Card>
									<View style={styles.head}>
										<View style={{ flex: 1, gap: 2 }}>
											<Txt variant="heading" accessibilityRole="header">
												{c.title}
											</Txt>
											<Txt variant="small" muted>
												{c.account ? `${c.about}: ${c.account}` : c.about}
											</Txt>
										</View>
										<Pill label={state.label} tone={state.tone} />
										{c.state === "on" || c.state === "off" ? (
											<Switch
												value={c.state === "on"}
												onValueChange={(v) => void flip(c, v)}
												disabled={busy !== null}
												trackColor={{ true: t.good, false: t.border }}
												thumbColor={t.thumb}
												{...webThumb(t)}
												accessibilityLabel={`${c.title}, ${c.state === "on" ? "on" : "off"}`}
												testID={`connection-switch-${c.name}`}
											/>
										) : null}
									</View>
									{!live || c.state === "needs_reconnect" ? (
										<View style={[styles.how, { backgroundColor: t.bg, borderColor: t.border }]} testID={`connect-how-${c.name}`}>
											<Txt variant="small">
												{c.state === "needs_reconnect"
													? "The provider stopped accepting this connection. On your computer, run:"
													: "To connect, on your computer run:"}
											</Txt>
											<Txt selectable style={styles.command}>
												{c.connect_command}
											</Txt>
										</View>
									) : null}
									{live && c.state !== "needs_reconnect" ? (
										<>
											{c.uses.map((u) => (
												<View key={u.key} style={[styles.use, { borderTopColor: t.separator }]}>
													<View style={{ flex: 1, gap: 2 }}>
														<Txt>{u.title}</Txt>
														<Txt variant="small" muted>
															{u.plain}
														</Txt>
														{!u.granted ? (
															<Txt variant="tiny" muted>
																Not allowed when you connected. Connect again on the computer to add it.
															</Txt>
														) : null}
													</View>
													<Switch
														value={u.on}
														onValueChange={(v) => void flipUse(c, u.key, v)}
														disabled={!u.granted || busy !== null}
														trackColor={{ true: t.good, false: t.border }}
														thumbColor={t.thumb}
														{...webThumb(t)}
														accessibilityLabel={`${u.title}, ${u.on ? "on" : "off"}${u.granted ? "" : ", not allowed"}`}
														testID={`use-${c.name}-${u.key}`}
													/>
												</View>
											))}
											<Txt variant="tiny" muted testID={`last-read-${c.name}`}>
												{c.last_sync_at
													? `Last read ${formatWhen(c.last_sync_at, tz)}${c.last_sync === "failed" ? " (it did not work)" : ""}. ${c.last_sync_note ?? ""}`
													: "Not read yet."}
												{c.waiting > 0 ? ` ${c.waiting} waiting in Approve.` : ""}
											</Txt>
											<View style={styles.actions}>
												{c.state === "on" && r.data?.list.can_reach_providers ? (
													<Button
														label="Read now"
														kind="secondary"
														icon="refresh-outline"
														onPress={() => void readNow(c)}
														busy={busy === `${c.name}:sync`}
														testID={`sync-${c.name}`}
													/>
												) : null}
												<Button
													label="Disconnect"
													kind="ghost"
													icon="unlink-outline"
													onPress={() => disconnect(c)}
													busy={act.busy}
													accessibilityLabel={`Disconnect ${c.title}`}
													testID={`disconnect-${c.name}`}
												/>
											</View>
										</>
									) : null}
								</Card>
							</View>
						);
					})}
					{r.data.invoices.length > 0 ? (
						<View>
							<SectionTitle>Open in QuickBooks</SectionTitle>
							<View style={{ paddingHorizontal: space.l }}>
								<Card style={{ gap: space.s }}>
									{r.data.invoices.map((i) => (
										<View key={i.id} style={styles.invoice} testID={`qb-invoice-${i.id}`}>
											<View style={{ flex: 1 }}>
												<Txt>{`${i.number ? `Invoice ${i.number}` : "Invoice"}${i.customer ? `, ${i.customer}` : ""}`}</Txt>
												<Txt variant="small" muted>
													{i.due_on ? (i.overdue ? `Overdue since ${i.due_on}` : `Due ${i.due_on}`) : "No due date"}
												</Txt>
											</View>
											<Txt variant="heading">{formatMoney(i.balance)}</Txt>
										</View>
									))}
									<Txt variant="tiny" muted>
										Read from QuickBooks. Not added to Money's totals, so nothing is counted twice.
									</Txt>
								</Card>
							</View>
						</View>
					) : null}
				</ScrollView>
			)}
			{act.sheets}
		</Screen>
	);
}

const styles = StyleSheet.create({
	head: { flexDirection: "row", alignItems: "center", gap: space.m, minHeight: TAP },
	use: { flexDirection: "row", alignItems: "center", gap: space.m, paddingTop: space.m, borderTopWidth: StyleSheet.hairlineWidth, minHeight: TAP },
	how: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, padding: space.m, gap: space.xs },
	actions: { flexDirection: "row", gap: space.s, flexWrap: "wrap" },
	invoice: { flexDirection: "row", alignItems: "center", gap: space.m, minHeight: TAP },
	problem: { marginHorizontal: space.l, padding: space.m, borderRadius: 10 },
	command: { fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }) },
});
