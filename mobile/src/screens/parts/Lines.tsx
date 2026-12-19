import { View } from "react-native";
import type { Line, Money } from "../../api/types";
import { formatMoney, redactCards } from "../../lib/format";
import { Card, Fact, Txt } from "../../ui/components";
import { space } from "../../ui/theme";

/** A document's lines and sums, exactly as the computer priced them (the phone adds nothing up). */
export function Lines({
	lines,
	subtotal,
	taxStatus,
	tax,
	total,
	extra,
}: {
	lines: Line[];
	subtotal: Money;
	taxStatus: string;
	tax: Money | null;
	total: Money;
	extra?: { label: string; value: Money; strong?: boolean }[];
}) {
	return (
		<Card>
			{lines.length === 0 ? <Txt muted>No lines.</Txt> : null}
			{lines.map((l, i) => (
				<View
					key={`${i}_${l.description.slice(0, 10)}`}
					style={{ gap: 2, paddingBottom: space.s }}
					accessible
					accessibilityLabel={`${l.description}, ${l.quantity} ${l.unit} at ${formatMoney(l.unit_price)}: ${formatMoney(l.amount)}`}
				>
					<View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.m }}>
						<Txt style={{ flex: 1 }}>{redactCards(l.description)}</Txt>
						<Txt style={{ fontWeight: "700" }}>{formatMoney(l.amount)}</Txt>
					</View>
					<Txt variant="small" muted>{`${l.quantity} ${l.unit} × ${formatMoney(l.unit_price)}`}</Txt>
				</View>
			))}
			<Fact label="Subtotal" value={formatMoney(subtotal)} />
			<Fact label="Tax" value={taxStatus === "unknown" ? "Not set yet" : taxStatus === "included" ? "Included" : formatMoney(tax, undefined, "Not set yet")} />
			<Fact label="Total" value={formatMoney(total)} strong />
			{extra?.map((e) => (
				<Fact key={e.label} label={e.label} value={formatMoney(e.value)} strong={e.strong} />
			))}
		</Card>
	);
}
