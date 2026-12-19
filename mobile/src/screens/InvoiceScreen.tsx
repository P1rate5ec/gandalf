import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import type { DocChannel, Invoice, PayLink, PayLinkChannel, PaymentMethod, SeenInvoice } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import type { BiometricResult } from "../lib/biometric";
import { addDays, amountText, formatDay, formatMoney, formatYmd, minorDigits, parseAmount, plainWord, todayIn } from "../lib/format";
import { afterSheet, useAct } from "../lib/guard";
import { REFUSAL_WORDS, refusalWords } from "../lib/refusals";
import { useLive } from "../session/LiveContext";
import { useSession } from "../session/SessionContext";
import { Button, Card, Chips, Field, Loaded, Notice, Pill, Row, RowCard, Screen, ScreenHeader, SectionTitle, Sheet, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";
import { byOwner, DOC_CHANNELS } from "./EstimateScreen";
import { statusTone } from "./LeadsScreen";
import { Lines } from "./parts/Lines";

export const METHODS: { value: PaymentMethod; label: string }[] = [
	{ value: "e_transfer", label: "e-Transfer" },
	{ value: "cash", label: "Cash" },
	{ value: "cheque", label: "Cheque" },
	{ value: "bank_transfer", label: "Bank transfer" },
	{ value: "other", label: "Other" },
];

const DUE: { value: string; label: string }[] = [
	{ value: "0", label: "On receipt" },
	{ value: "15", label: "In 15 days" },
	{ value: "30", label: "In 30 days" },
];

const seenOf = (i: Invoice): SeenInvoice => ({ total_minor: i.total.minor, number: i.number });

const LINK_CHANNELS: { value: PayLinkChannel; label: string }[] = [
	{ value: "sms", label: "Text" },
	{ value: "email", label: "Email" },
];

/** The pay link's state in plain words (contract section "payments", D-181). */
export function payLinkWords(link: PayLink, tz: string): { title: string; detail: string; tone: "plain" | "good" | "danger" } {
	const amount = link.amount ? formatMoney(link.amount) : "";
	switch (link.state) {
		case "waiting":
			return { title: "Pay link waiting in Approve", detail: `For ${amount}. Nothing goes out until you approve it.`, tone: "plain" };
		case "approved":
			return { title: "Pay link approved", detail: `For ${amount}. It goes out when sending is on.`, tone: "plain" };
		case "sent":
			return { title: "Pay link sent", detail: `For ${amount}${link.expires_at ? `, works until ${formatDay(link.expires_at, tz)}` : ""}.`, tone: "plain" };
		case "expired":
			return { title: "Pay link expired", detail: "Not paid on it. You can send a new one.", tone: "plain" };
		case "paid_online":
			return { title: "Paid online", detail: `${amount} came in on the pay link and is recorded below.`, tone: "good" };
		case "paid_unapplied":
			return {
				title: "Paid online, not recorded",
				detail: `${amount} came in on the pay link but was not put on this invoice (it changed, or was paid another way). Check it at the payment provider.`,
				tone: "danger",
			};
		default:
			return { title: "No pay link", detail: "The customer pays by card on the payment provider's page; no card ever reaches Gandalf.", tone: "plain" };
	}
}

export default function InvoiceScreen({ confirm }: { confirm?: (p: string) => Promise<BiometricResult> }) {
	const { id } = useLocalSearchParams<{ id: string }>();
	const invoiceId = String(id ?? "");
	const router = useRouter();
	const t = useTheme();
	const tz = useBusinessTz();
	const { api, me } = useSession();
	const live = useLive();
	const r = useResource((x) => x.invoice(invoiceId), invoiceId);
	const act = useAct({ confirm, onDone: () => void r.refresh() });
	const [sheet, setSheet] = useState<"pay" | "issue" | "link" | null>(null);
	const [linkChannel, setLinkChannel] = useState<PayLinkChannel>("sms");
	const [amount, setAmount] = useState("");
	const [method, setMethod] = useState<PaymentMethod>("e_transfer");
	const [due, setDue] = useState("15");
	const [channel, setChannel] = useState<DocChannel>("email");
	const [disputing, setDisputing] = useState(false);
	const i = r.data;
	// Money that came in on a pay link is news until the invoice is opened (D-182).
	const unseen = i?.pay_link && !i.pay_link.seen ? i.id : null;
	useEffect(() => {
		if (unseen) void api.payLinkSeen(unseen).catch(() => undefined);
	}, [api, unseen]);
	const parsed = i ? parseAmount(amount, i.total.currency) : null;

	const facts = (x: Invoice) => `Invoice ${x.number} · ${x.contact ?? "No customer named"}\nTotal ${formatMoney(x.total)} · owed ${formatMoney(x.balance)}`;

	const openPay = (x: Invoice) => {
		// The office ledger keeps hundredths: a currency with other minor units is recorded on the
		// computer (the computer refuses it too, 422 unsupported_currency).
		if (minorDigits(x.total.currency) !== 2) {
			act.setNotice({ text: REFUSAL_WORDS.unsupported_currency!, tone: "danger" });
			return;
		}
		setAmount(amountText(x.balance));
		setMethod("e_transfer");
		setSheet("pay");
	};

	const pay = (x: Invoice) => {
		const m = parseAmount(amount, x.total.currency);
		if (!m) return;
		const day = todayIn(tz);
		setSheet(null);
		afterSheet(() =>
			act.ask({
				title: "Record this payment?",
				detail: `${formatMoney(m)} by ${METHODS.find((y) => y.value === method)?.label ?? method}, received ${formatYmd(day)}\n${facts(x)}`,
				confirmLabel: `Record ${formatMoney(m)}`,
				faceId: true,
				run: async () => {
					const res = await api.recordPayment(x.id, seenOf(x), m, method, day);
					return res.due.minor === 0 ? "Recorded. Paid in full." : `Recorded. ${formatMoney(res.due)} still owed.`;
				},
			}),
		);
	};

	const issue = (x: Invoice) => {
		const day = addDays(todayIn(tz), Number(due));
		setSheet(null);
		const how = DOC_CHANNELS.find((c) => c.value === channel)?.label.toLowerCase() ?? channel;
		afterSheet(() =>
			act.ask({
				title: "Issue this invoice?",
				detail: `${facts(x)}\nDue ${formatYmd(day)}, by ${how}${byOwner(channel) ? " (you hand it over yourself)" : ". The message waits in Approve; nothing goes out until you approve it."}`,
				confirmLabel: "Issue invoice",
				faceId: true,
				run: async () => {
					const res = await api.issueInvoice(x.id, seenOf(x), day, channel, byOwner(channel));
					void live.refreshApprovals();
					return res.message_id
						? "The invoice's message is waiting in Approve. Nothing went out yet."
						: me?.simulation
							? "Issued. Simulation: nothing real was sent."
							: "Issued.";
				},
			}),
		);
	};

	const sendLink = (x: Invoice) => {
		setSheet(null);
		const how = LINK_CHANNELS.find((c) => c.value === linkChannel)?.label.toLowerCase() ?? linkChannel;
		afterSheet(() =>
			act.ask({
				title: "Send a pay link?",
				detail: `${facts(x)}\nA payment page for ${formatMoney(x.balance)}, by ${how}. The customer types the card on the payment provider's page only. The message waits in Approve; nothing goes out until you approve it.`,
				confirmLabel: `Pay link for ${formatMoney(x.balance)}`,
				faceId: true,
				run: async () => {
					await api.sendPayLink(x.id, seenOf(x), x.balance.minor, linkChannel);
					void live.refreshApprovals();
					return "The pay link's message is waiting in Approve. Nothing went out yet.";
				},
			}),
		);
	};

	const voidIt = (x: Invoice) =>
		act.ask({
			title: "Void this invoice?",
			detail: `${facts(x)}\nA voided invoice can't be used again.`,
			confirmLabel: "Void invoice",
			faceId: true,
			danger: true,
			run: async () => {
				await api.voidInvoice(x.id, seenOf(x));
				return "Voided.";
			},
		});

	const dispute = async (x: Invoice) => {
		setDisputing(true);
		act.setNotice(null);
		try {
			await api.disputeInvoice(x.id, !x.disputed);
			act.setNotice({ text: x.disputed ? "No longer marked disputed." : "Marked disputed. Reminders hold off.", tone: "good" });
			void r.refresh();
		} catch (e) {
			act.setNotice({ text: refusalWords(e), tone: "danger" });
		} finally {
			setDisputing(false);
		}
	};

	const open = i && (i.state === "issued" || i.state === "part_paid");
	return (
		<Screen>
			<ScreenHeader title={i ? `Invoice ${i.number}` : "Invoice"} back subtitle={i ? `${i.title} · ${plainWord(i.kind)}` : undefined} />
			{act.notice ? <Notice text={act.notice.text} tone={act.notice.tone} testID="invoice-notice" /> : null}
			<Loaded r={r}>
				{(i) => (
					<ScrollView
						contentContainerStyle={{ paddingBottom: space.xxl }}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
					>
						<View style={{ paddingHorizontal: space.l, gap: space.s }}>
							<Card tone={i.overdue ? "danger" : "plain"}>
								<View style={{ flexDirection: "row", gap: space.s, flexWrap: "wrap" }}>
									<Pill label={plainWord(i.state)} tone={statusTone(i.state)} />
									{i.overdue ? <Pill label="Late" tone="danger" /> : null}
									{i.disputed ? <Pill label="Disputed" tone="accent" /> : null}
								</View>
								<Txt variant="small" muted>
									Still owed
								</Txt>
								<Txt variant="hero" testID="invoice-balance">
									{formatMoney(i.balance)}
								</Txt>
								<Txt>{`${i.contact ?? "No customer named"} · total ${formatMoney(i.total)}`}</Txt>
								<Txt muted>{i.due_at ? `${i.overdue ? "Was due" : "Due"} ${formatDay(i.due_at, tz)}` : "No due date yet"}</Txt>
							</Card>
							{i.state === "draft" || i.state === "awaiting_release" ? (
								<Button label="Issue to customer" icon="paper-plane-outline" onPress={() => setSheet("issue")} busy={act.busy} testID="invoice-issue" />
							) : null}
							{open ? (
								<Button label="Record a payment" kind="good" icon="cash-outline" onPress={() => openPay(i)} busy={act.busy} testID="invoice-pay" />
							) : null}
							{i.pay_link ? (
								<Card tone={payLinkWords(i.pay_link, tz).tone === "danger" ? "danger" : "plain"}>
									<Txt variant="small" muted>
										Online payment
									</Txt>
									<Txt testID="invoice-pay-link-state">{payLinkWords(i.pay_link, tz).title}</Txt>
									<Txt muted>{payLinkWords(i.pay_link, tz).detail}</Txt>
									{open && i.pay_link.available && !i.disputed && minorDigits(i.total.currency) === 2 ? (
										<Button
											label={i.pay_link.state === "none" || i.pay_link.state === "expired" ? "Send pay link" : "Send a new pay link"}
											kind="secondary"
											icon="card-outline"
											onPress={() => setSheet("link")}
											busy={act.busy}
											testID="invoice-send-pay-link"
										/>
									) : null}
								</Card>
							) : null}
							<View style={{ flexDirection: "row", gap: space.s }}>
								{i.state !== "draft" && i.state !== "void" ? (
									<Button
										label={i.disputed ? "Clear dispute" : "Mark disputed"}
										kind="secondary"
										icon="flag-outline"
										onPress={() => void dispute(i)}
										busy={disputing}
										style={{ flex: 1 }}
										testID="invoice-dispute"
									/>
								) : null}
								{i.state === "draft" || i.state === "awaiting_release" || i.state === "issued" ? (
									<Button label="Void" kind="secondary" icon="trash-outline" onPress={() => voidIt(i)} style={{ flex: 1 }} testID="invoice-void" />
								) : null}
							</View>
							{i.state === "awaiting_release" ? (
								<Button label="Its message is in Approve" kind="ghost" icon="checkmark-circle-outline" onPress={() => router.push("/approve" as never)} />
							) : null}
						</View>
						<SectionTitle>Lines</SectionTitle>
						<View style={{ paddingHorizontal: space.l }}>
							<Lines
								lines={i.lines}
								subtotal={i.subtotal}
								taxStatus={i.tax_status}
								tax={i.tax}
								total={i.total}
								extra={[
									...(i.credited.minor > 0 ? [{ label: "Credited", value: i.credited }] : []),
									{ label: "Paid", value: i.paid },
									{ label: "Still owed", value: i.balance, strong: true },
								]}
							/>
						</View>
						<SectionTitle>{`Payments (${i.payments.length})`}</SectionTitle>
						<RowCard>
							{i.payments.length === 0 ? (
								<Txt muted style={{ padding: space.l }}>
									No payments yet.
								</Txt>
							) : (
								i.payments.map((p, n) => (
									<Row
										key={p.id}
										divider={n > 0}
										icon={p.reversed || p.reverses_id ? "arrow-undo-outline" : "cash-outline"}
										title={`${formatMoney(p.amount)} · ${plainWord(p.method)}`}
										detail={`${formatDay(p.received_at, tz)}${p.reversed ? " · taken back" : p.reverses_id ? " · takes back a payment" : ""}`}
									/>
								))
							)}
						</RowCard>
						{i.job_id ? (
							<View style={{ padding: space.l }}>
								<Button
									label="Open the job"
									kind="secondary"
									icon="hammer-outline"
									onPress={() => router.push(`/jobs/${encodeURIComponent(i.job_id!)}` as never)}
								/>
							</View>
						) : null}
					</ScrollView>
				)}
			</Loaded>
			<Sheet
				visible={sheet === "pay"}
				title="Record a payment"
				detail={i ? `Invoice ${i.number}: ${formatMoney(i.balance)} owed. A card is never recorded here.` : undefined}
				onClose={() => setSheet(null)}
			>
				<Field label={`Amount (${i?.total.currency ?? ""})`} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" testID="pay-amount" />
				{amount && !parsed ? <Txt color={t.danger}>Type an amount like 1250.00</Txt> : null}
				<Chips label="How it came" value={method} onChange={setMethod} options={METHODS} testID="pay-method" />
				<Button label="Next" icon="arrow-forward" onPress={() => i && pay(i)} disabled={!parsed} testID="pay-next" />
				<Button label="Cancel" kind="secondary" onPress={() => setSheet(null)} />
			</Sheet>
			<Sheet
				visible={sheet === "issue"}
				title="Issue the invoice"
				detail="Text and email wait in Approve for the exact words. Paper and in person are you handing it over."
				onClose={() => setSheet(null)}
			>
				<Chips label="Due" value={due} onChange={setDue} options={DUE} testID="issue-due" />
				<Chips label="How it goes" value={channel} onChange={setChannel} options={DOC_CHANNELS} testID="issue-channel" />
				<Button label="Next" icon="arrow-forward" onPress={() => i && issue(i)} testID="issue-next" />
				<Button label="Cancel" kind="secondary" onPress={() => setSheet(null)} />
			</Sheet>
			<Sheet
				visible={sheet === "link"}
				title="Send a pay link"
				detail={i ? `A payment page for ${formatMoney(i.balance)}, what is still owed. A newer link replaces an older one.` : undefined}
				onClose={() => setSheet(null)}
			>
				<Chips label="How it goes" value={linkChannel} onChange={setLinkChannel} options={LINK_CHANNELS} testID="pay-link-channel" />
				<Button label="Next" icon="arrow-forward" onPress={() => i && sendLink(i)} testID="pay-link-next" />
				<Button label="Cancel" kind="secondary" onPress={() => setSheet(null)} />
			</Sheet>
			{act.sheets}
		</Screen>
	);
}
