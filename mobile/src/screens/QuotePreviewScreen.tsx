import { useLocalSearchParams } from "expo-router";
import { RefreshControl, ScrollView, View } from "react-native";
import { ANSWER_WORDS, type QuoteAnswer, type QuotePreview } from "../api/quotes";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatDay, formatMoney, formatWhen, redactCards } from "../lib/format";
import { Card, Fact, Loaded, Pill, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";

/*
 * What the customer sees on the link (contract "quotes", D-166), and their answers. A marked-up
 * line shows its amount only, as on the link. The link goes out with the estimate's own message,
 * after approval; it is never sent from this screen.
 */

const LINK_WORDS: Record<QuotePreview["link_state"], string> = {
	links_off: "Online acceptance is off: the computer has no website address or link key. The customer gets the estimate without a link.",
	not_sent: "The link exists once the estimate is sent. Approve it, then send it from the estimate's page.",
	ready: "The customer can read this version and accept it online. The link goes out with the estimate's message.",
};

export function AnswerCard({ a, tz }: { a: QuoteAnswer; tz: string }) {
	const tone = a.outcome === "applied" ? "good" : a.outcome === "stale" ? "danger" : "accent";
	return (
		<View testID={`quote-answer-${a.id}`}>
			<Card>
				<View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.s }}>
					<Txt variant="heading" style={{ flex: 1 }}>
						{a.kind === "accepted" ? `Accepted by ${a.signer_name ?? "the customer"}` : "Question"}
					</Txt>
					<Pill label={a.seen ? "Seen" : "New"} tone={a.seen ? "plain" : "primary"} />
				</View>
				<Txt muted>{`Estimate ${a.estimate_number} version ${a.version} · ${formatWhen(a.answered_at, tz)}`}</Txt>
				{a.question ? <Txt>{redactCards(a.question)}</Txt> : null}
				{a.outcome ? <Pill label={ANSWER_WORDS[a.outcome]} tone={tone} /> : null}
				{a.detail ? (
					<Txt variant="small" muted>
						{a.detail}
					</Txt>
				) : null}
			</Card>
		</View>
	);
}

export default function QuotePreviewScreen() {
	const { id } = useLocalSearchParams<{ id: string }>();
	const estimateId = String(id ?? "");
	const t = useTheme();
	const tz = useBusinessTz();
	const r = useResource(async (api) => {
		const [preview, answers] = await Promise.all([api.quotePreview(estimateId), api.quoteAnswers({ estimate_id: estimateId })]);
		return { preview, answers: answers.answers };
	}, estimateId);
	return (
		<Screen>
			<ScreenHeader title="The customer's view" back subtitle={r.data ? `Estimate ${r.data.preview.number}, version ${r.data.preview.version}` : undefined} />
			<Loaded r={r}>
				{({ preview: p, answers }) => (
					<ScrollView
						contentContainerStyle={{ padding: space.l, gap: space.m, paddingBottom: space.xxl }}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
					>
						<Card>
							<Txt variant="small" muted>
								{p.business ?? "Your business"}
							</Txt>
							<Txt variant="title">{`Estimate ${p.number}: ${p.title}`}</Txt>
							<Txt muted>{p.valid_until ? `Version ${p.version}. It holds until ${formatDay(p.valid_until, tz)}.` : `Version ${p.version}.`}</Txt>
						</Card>
						<Card>
							{p.lines.map((l, i) => (
								<View
									key={`${i}_${l.description.slice(0, 10)}`}
									style={{ gap: 2, paddingBottom: space.s }}
									accessible
									accessibilityLabel={`${l.description}, ${l.quantity} ${l.unit}${l.unit_price ? ` at ${formatMoney(l.unit_price)}` : ""}: ${formatMoney(l.amount)}`}
								>
									<View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.m }}>
										<Txt style={{ flex: 1 }}>{redactCards(l.description)}</Txt>
										<Txt style={{ fontWeight: "700" }}>{formatMoney(l.amount)}</Txt>
									</View>
									<Txt variant="small" muted>
										{l.unit_price ? `${l.quantity} ${l.unit} × ${formatMoney(l.unit_price)}` : `${l.quantity} ${l.unit}`}
									</Txt>
								</View>
							))}
							<Fact label="Subtotal" value={formatMoney(p.subtotal)} />
							<Fact
								label="Tax"
								value={p.tax_status === "unknown" ? "Not set yet" : p.tax_status === "included" ? "Included" : formatMoney(p.tax, undefined, "Not set yet")}
							/>
							<Fact label="Total" value={formatMoney(p.total)} strong />
						</Card>
						{p.notes ? (
							<Card>
								<Txt variant="heading">Notes</Txt>
								<Txt>{redactCards(p.notes)}</Txt>
							</Card>
						) : null}
						{p.terms ? (
							<Card>
								<Txt variant="heading">Terms</Txt>
								<Txt>{redactCards(p.terms)}</Txt>
							</Card>
						) : null}
						<Card tone={p.link_state === "ready" ? "accent" : "plain"}>
							<Txt variant="heading">Accepting online</Txt>
							<Txt testID="quote-link-state">{LINK_WORDS[p.link_state]}</Txt>
							{p.link_state === "ready" ? (
								<Txt variant="small" muted>
									The customer types their name and ticks that they agree. The record keeps the name, the time and this exact version. Ask counsel before
									relying on it with a real customer.
								</Txt>
							) : null}
						</Card>
						<SectionTitle>Answers on the link</SectionTitle>
						{answers.length === 0 ? <Txt muted>None yet.</Txt> : answers.map((a) => <AnswerCard key={a.id} a={a} tz={tz} />)}
					</ScrollView>
				)}
			</Loaded>
		</Screen>
	);
}
