import { useState } from "react";
import { FlatList, RefreshControl, View } from "react-native";
import type { SeenRequest, StockRequest, StockRequestStatus } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import type { BiometricResult } from "../lib/biometric";
import { formatMoney, formatShort, formatWhen, plainWord } from "../lib/format";
import { afterSheet, useAct } from "../lib/guard";
import { useSession } from "../session/SessionContext";
import { Button, Card, Chips, EmptyView, Loaded, Notice, Pill, Screen, ScreenHeader, Sheet, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";

const seenOf = (r: StockRequest): SeenRequest => ({
	quantity: r.quantity,
	unit_price_minor: r.unit_price?.minor ?? null,
	currency: r.unit_price?.currency ?? null,
});

type RequestView = "pending_owner_approval" | "approved";
const VIEWS: { value: RequestView; label: string }[] = [
	{ value: "pending_owner_approval", label: "Waiting for you" },
	{ value: "approved", label: "Holds" },
];

const HOLD: { value: string; label: string }[] = [
	{ value: "1", label: "1 day" },
	{ value: "3", label: "3 days" },
	{ value: "7", label: "A week" },
];

export default function StockRequestsScreen({ confirm }: { confirm?: (p: string) => Promise<BiometricResult> }) {
	const t = useTheme();
	const tz = useBusinessTz();
	const { api } = useSession();
	const [view, setView] = useState<RequestView>("pending_owner_approval");
	const r = useResource((x) => x.stockRequests(view as StockRequestStatus), view);
	const act = useAct({ confirm, onDone: () => void r.refresh() });
	const [holding, setHolding] = useState<StockRequest | null>(null);
	const [days, setDays] = useState("3");

	const facts = (q: StockRequest) =>
		`${q.quantity} × ${q.product}${q.unit_price ? ` at ${formatMoney(q.unit_price)} each` : " (no price set)"}\n${plainWord(q.kind)}, asked ${formatShort(q.at, tz)}`;

	const approve = (q: StockRequest) => {
		const until = new Date(Date.now() + Number(days) * 86_400_000).toISOString();
		setHolding(null);
		afterSheet(() =>
			act.ask({
				title: "Approve and hold?",
				detail: `${facts(q)}\nHeld for them until ${formatWhen(until, tz)}.`,
				confirmLabel: "Approve and hold",
				faceId: true,
				run: async () => {
					const res = await api.decideStockRequest(q.id, "approve", seenOf(q), until);
					return res.held > 0 ? `Approved. ${res.held} held until ${formatWhen(until, tz)}.` : "Approved.";
				},
			}),
		);
	};
	const decline = (q: StockRequest) =>
		act.ask({
			title: "Decline this request?",
			detail: facts(q),
			confirmLabel: "Decline",
			faceId: true,
			danger: true,
			run: async () => {
				await api.decideStockRequest(q.id, "decline", seenOf(q));
				return "Declined.";
			},
		});
	const cancel = (q: StockRequest) =>
		act.ask({
			title: "Let this hold go?",
			detail: `${facts(q)}${q.hold_ends ? `\nHeld until ${formatWhen(q.hold_ends, tz)}.` : ""}\nWhat is held goes back on sale.`,
			confirmLabel: "Let it go",
			faceId: true,
			danger: true,
			run: async () => {
				const res = await api.cancelStockRequest(q.id, seenOf(q));
				return res.released > 0 ? `Cancelled. ${res.released} back on sale.` : "Cancelled.";
			},
		});

	return (
		<Screen>
			<ScreenHeader title="Buyer requests" back subtitle="Holds and purchases buyers asked for" />
			<View style={{ paddingHorizontal: space.l, paddingBottom: space.s }}>
				<Chips value={view} onChange={setView} options={VIEWS} testID="requests-view" />
			</View>
			{act.notice ? <Notice text={act.notice.text} tone={act.notice.tone} testID="requests-notice" /> : null}
			<Loaded r={r}>
				{(d) => (
					<FlatList
						data={d.requests}
						keyExtractor={(q) => q.id}
						contentContainerStyle={{ padding: space.l, gap: space.s }}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
						ListEmptyComponent={
							view === "approved" ? (
								<EmptyView title="No holds" detail="Items you agreed to hold for a buyer show here until the hold ends." />
							) : (
								<EmptyView title="No buyer requests" detail="When a buyer asks to hold or buy an item, it waits here for you." />
							)
						}
						renderItem={({ item: q }) => {
							// An older computer sends no status: the list it sends is what waits for a yes.
							const held = (q.status ?? "pending_owner_approval") === "approved";
							return (
								<Card>
									<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
										<Pill label={plainWord(q.kind)} tone="primary" />
										{held ? (
											<Pill label={q.hold_ends ? `Held until ${formatWhen(q.hold_ends, tz)}` : "Held"} tone="good" />
										) : (
											<Pill label="Face ID needed" tone="accent" />
										)}
										<Pill label={`Asked ${formatShort(q.at, tz)}`} />
									</View>
									<Txt variant="heading">{q.product}</Txt>
									<Txt>{`${q.quantity} × ${q.unit_price ? formatMoney(q.unit_price) : "no price set"}`}</Txt>
									{held ? (
										<Button
											label="Let it go"
											kind="danger"
											icon="scan"
											onPress={() => cancel(q)}
											busy={act.busy}
											testID={`cancel-${q.id}`}
											accessibilityLabel={`Let the hold go: ${q.product}`}
										/>
									) : (
										<View style={{ flexDirection: "row", gap: space.s }}>
											<Button label="Decline" kind="secondary" icon="close" onPress={() => decline(q)} style={{ flex: 1 }} testID={`decline-${q.id}`} />
											<Button
												label="Approve"
												kind="good"
												icon="scan"
												onPress={() => setHolding(q)}
												busy={act.busy}
												style={{ flex: 1.4 }}
												testID={`approve-${q.id}`}
											/>
										</View>
									)}
								</Card>
							);
						}}
					/>
				)}
			</Loaded>
			<Sheet
				visible={holding !== null}
				title="Hold it for how long?"
				detail={holding ? `${holding.quantity} × ${holding.product}` : undefined}
				onClose={() => setHolding(null)}
			>
				<Chips value={days} onChange={setDays} options={HOLD} testID="hold-days" />
				<Button label="Next" icon="arrow-forward" onPress={() => holding && approve(holding)} testID="hold-next" />
				<Button label="Cancel" kind="secondary" onPress={() => setHolding(null)} />
			</Sheet>
			{act.sheets}
		</Screen>
	);
}
