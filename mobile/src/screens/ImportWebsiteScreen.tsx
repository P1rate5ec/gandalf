import { useState } from "react";
import { RefreshControl, ScrollView, View } from "react-native";
import { type ImportView, SKIP_WORDS, type WebsiteFact, waiting } from "../api/onboard";
import { useResource } from "../hooks/useResource";
import { refusalWords } from "../lib/refusals";
import { useSession } from "../session/SessionContext";
import { Button, Card, EmptyView, ErrorView, Field, LoadingView, Notice, Pill, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";

// More > Setup > Import from website (D-164). The computer reads a few pages of the owner's own
// site and lists what they state, each beside the page and the words it came from. Accept writes
// exactly the value shown into the business file; Reject writes nothing; what the site does not
// say stays unknown.

const DECIDED: Record<WebsiteFact["state"], string> = {
	proposed: "Waiting for you",
	confirmed: "Accepted",
	declined: "Rejected",
	superseded: "Replaced by a newer reading",
};

function FactCard({ f, busy, onAccept, onReject }: { f: WebsiteFact; busy: string | null; onAccept: () => void; onReject: () => void }) {
	const open = f.state === "proposed";
	return (
		<Card>
			<View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.s, alignItems: "center" }} testID={`fact-${f.path}`}>
				<Txt variant="heading" style={{ flexShrink: 1 }} accessibilityRole="header">
					{f.title}
				</Txt>
				{open ? null : <Pill label={DECIDED[f.state]} tone={f.state === "confirmed" ? "good" : "plain"} />}
			</View>
			<Txt variant="small" muted>
				The website says
			</Txt>
			<Txt style={{ fontStyle: "italic" }} testID={`fact-quote-${f.path}`}>{`“${f.quote}”`}</Txt>
			<Txt variant="tiny" muted>
				{`on ${f.source_url}`}
			</Txt>
			<Txt variant="small" muted>
				Would be saved as
			</Txt>
			<Txt testID={`fact-shown-${f.path}`}>{f.shown}</Txt>
			<Txt variant="small" muted>
				{`Now: ${f.now}`}
			</Txt>
			{open ? (
				<View style={{ flexDirection: "row", gap: space.s }}>
					<Button
						label="Accept"
						icon="checkmark-outline"
						style={{ flex: 1 }}
						busy={busy === `accept:${f.proposal_id}`}
						disabled={busy !== null}
						onPress={onAccept}
						accessibilityLabel={`Accept ${f.title}: ${f.shown}`}
						testID={`fact-accept-${f.path}`}
					/>
					<Button
						label="Reject"
						kind="secondary"
						icon="close-outline"
						style={{ flex: 1 }}
						busy={busy === `reject:${f.proposal_id}`}
						disabled={busy !== null}
						onPress={onReject}
						accessibilityLabel={`Reject ${f.title}`}
						testID={`fact-reject-${f.path}`}
					/>
				</View>
			) : null}
		</Card>
	);
}

export default function ImportWebsiteScreen() {
	const t = useTheme();
	const { api } = useSession();
	const r = useResource((x) => x.websiteImport());
	const [address, setAddress] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);

	const read = async () => {
		setBusy("read");
		setNotice(null);
		try {
			const got: ImportView = await api.importWebsite(address);
			r.setData((prev) => ({ ...got, on: prev?.on ?? true }));
			const skipped = got.skipped ?? [];
			setNotice({
				text: `${got.facts.length} ${got.facts.length === 1 ? "fact" : "facts"} found. Nothing is saved until you accept it.${skipped.length > 0 ? ` Not shown: ${skipped.map((s) => `${s.path} (${SKIP_WORDS[s.why]})`).join("; ")}.` : ""}`,
				tone: "good",
			});
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
		} finally {
			setBusy(null);
		}
	};

	const replace = (fact: WebsiteFact | null) => {
		if (!fact) return;
		r.setData((prev) => (prev ? { ...prev, facts: prev.facts.map((f) => (f.proposal_id === fact.proposal_id ? fact : f)) } : prev));
	};

	const decide = async (kind: "accept" | "reject", f: WebsiteFact) => {
		setBusy(`${kind}:${f.proposal_id}`);
		setNotice(null);
		try {
			if (kind === "accept") {
				const done = await api.acceptFact(f);
				replace(done.fact);
				setNotice({ text: `Saved: ${f.title}. ${done.note}`, tone: "good" });
			} else {
				replace((await api.rejectFact(f.proposal_id)).fact);
				setNotice({ text: `Not saved: ${f.title}. Your business file is unchanged.`, tone: "good" });
			}
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
			await r.refresh();
		} finally {
			setBusy(null);
		}
	};

	const v = r.data;
	const left = v ? waiting(v.facts) : 0;
	return (
		<Screen>
			<ScreenHeader title="Import from website" back subtitle="Your own site's facts, one by one" />
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="import-notice" /> : null}
			{r.loading ? (
				<LoadingView />
			) : !v ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ paddingBottom: space.xxl }}
					keyboardShouldPersistTaps="handled"
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
				>
					<View style={{ paddingHorizontal: space.l, gap: space.m }}>
						{v.on === false ? (
							<Card>
								<Txt variant="heading">Not set up on your computer</Txt>
								<Txt variant="small" muted>
									Reading a website is off on the computer. Bobby turns it on.
								</Txt>
							</Card>
						) : (
							<>
								<Field
									label="Your website's address"
									value={address}
									onChangeText={setAddress}
									placeholder="www.example.com"
									autoCapitalize="none"
									autoCorrect={false}
									keyboardType="url"
									maxLength={300}
									testID="import-address"
								/>
								<Txt variant="small" muted>
									Your computer reads a few pages of your own site, as its robots.txt allows. Nothing is saved until you accept it.
								</Txt>
								<Button
									label={busy === "read" ? "Reading a few pages…" : "Read my website"}
									icon="globe-outline"
									busy={busy === "read"}
									disabled={address.trim().length < 3 || (busy !== null && busy !== "read")}
									onPress={() => void read()}
									testID="import-read"
								/>
							</>
						)}
						{v.import?.state === "failed" && v.import.failure_words ? <Notice text={v.import.failure_words} tone="danger" testID="import-failed" /> : null}
					</View>
					{v.import ? <SectionTitle>{left > 0 ? `${left} to look at, from ${v.import.address}` : `From ${v.import.address}`}</SectionTitle> : null}
					<View style={{ paddingHorizontal: space.l, gap: space.s }}>
						{v.import && v.facts.length === 0 && v.import.state === "done" ? (
							<EmptyView
								icon="document-text-outline"
								title="Nothing found"
								detail="The website did not state anything Gandalf can use. What it does not say stays unknown."
							/>
						) : null}
						{v.facts.map((f) => (
							<FactCard key={f.proposal_id} f={f} busy={busy} onAccept={() => void decide("accept", f)} onReject={() => void decide("reject", f)} />
						))}
					</View>
				</ScrollView>
			)}
		</Screen>
	);
}
