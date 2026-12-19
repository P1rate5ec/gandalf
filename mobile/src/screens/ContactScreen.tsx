import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Linking, RefreshControl, ScrollView, View } from "react-native";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { displayName, formatMoney, formatPhone, formatWhen, plainWord, redactCards, telUrl } from "../lib/format";
import { refusalWords } from "../lib/refusals";
import { OfflineNote } from "../offline/ui";
import { useLive } from "../session/LiveContext";
import { useSession } from "../session/SessionContext";
import { Button, Card, Field, Loaded, Notice, Pill, Row, RowCard, Screen, ScreenHeader, SectionTitle, Sheet, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";
import { ComposeSheet } from "./parts/ComposeSheet";

export default function ContactScreen() {
	const { id } = useLocalSearchParams<{ id: string }>();
	const contactId = String(id ?? "");
	const router = useRouter();
	const t = useTheme();
	const tz = useBusinessTz();
	const { api } = useSession();
	const live = useLive();
	const r = useResource((x) => x.contact(contactId), contactId);
	const [editing, setEditing] = useState(false);
	const [composing, setComposing] = useState(false);
	const [name, setName] = useState("");
	const [notes, setNotes] = useState("");
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);
	const c = r.data;
	const title = c ? displayName(c.name, c.phone) : "Contact";
	const tel = c?.phone ? telUrl(c.phone) : null;

	const openEdit = () => {
		setName(c?.name ?? "");
		setNotes(c?.notes ?? "");
		setEditing(true);
	};
	const save = async () => {
		if (!c) return;
		setBusy(true);
		try {
			const change: { name?: string; notes?: string } = {};
			if (name !== (c.name ?? "")) change.name = name;
			if (notes !== (c.notes ?? "")) change.notes = notes;
			if (change.name === undefined && change.notes === undefined) {
				setEditing(false);
				return;
			}
			const saved = await api.editContact(c.id, change);
			r.setData(() => saved);
			setEditing(false);
			setNotice({ text: change.name !== undefined ? "Saved. The name is now your word, not the caller's read-back." : "Saved.", tone: "good" });
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
			setEditing(false);
		} finally {
			setBusy(false);
		}
	};

	return (
		<Screen>
			<ScreenHeader title={title} back />
			<OfflineNote data={r.data} />
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="contact-notice" /> : null}
			<Loaded r={r}>
				{(c) => (
					<ScrollView
						contentContainerStyle={{ paddingBottom: space.xxl }}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
					>
						<View style={{ paddingHorizontal: space.l, flexDirection: "row", gap: space.s }}>
							{tel ? <Button label="Call" icon="call" onPress={() => void Linking.openURL(tel)} style={{ flex: 1 }} /> : null}
							<Button
								label="Message"
								kind={tel ? "secondary" : "primary"}
								icon="chatbubble-outline"
								onPress={() => setComposing(true)}
								style={{ flex: 1 }}
								testID="contact-message"
							/>
						</View>
						<SectionTitle right={<Button label="Edit" kind="ghost" icon="pencil" onPress={openEdit} style={{ minHeight: 36 }} testID="contact-edit" />}>
							Details
						</SectionTitle>
						<RowCard>
							<Row icon="person-outline" title={c.name ?? "No name yet"} detail="Name" />
							<Row divider icon="call-outline" title={c.phone ? formatPhone(c.phone) : "No number yet"} detail="Phone" />
							<Row divider icon="mail-outline" title={c.email ?? "No email yet"} detail="Email" />
							<Row divider icon="location-outline" title={c.address ?? "Address not set yet"} detail="Address" />
						</RowCard>
						<SectionTitle>Notes</SectionTitle>
						<View style={{ paddingHorizontal: space.l }}>
							<Card>
								<Txt muted={!c.notes} testID="contact-notes">
									{c.notes ? redactCards(c.notes) : "No notes yet. Tap Edit to add some."}
								</Txt>
							</Card>
						</View>
						<SectionTitle>Conversation</SectionTitle>
						<RowCard>
							<Row
								icon="chatbubbles-outline"
								title="Open the conversation"
								detail="Calls, texts and emails with them"
								onPress={() => router.push(`/thread/${encodeURIComponent(c.id)}` as never)}
								testID="contact-thread"
							/>
						</RowCard>
						<SectionTitle>{`Jobs (${c.jobs.length})`}</SectionTitle>
						<RowCard>
							{c.jobs.length === 0 ? (
								<Txt muted style={{ padding: space.l }}>
									No jobs yet.
								</Txt>
							) : (
								c.jobs.map((j, i) => (
									<Row
										key={j.id}
										divider={i > 0}
										icon="hammer-outline"
										title={j.title}
										detail={[plainWord(j.stage), j.value ? formatMoney(j.value) : null].filter(Boolean).join(" · ")}
										onPress={() => router.push(`/jobs/${encodeURIComponent(j.id)}` as never)}
									/>
								))
							)}
						</RowCard>
						<SectionTitle>{`Calls (${c.calls.length})`}</SectionTitle>
						<RowCard>
							{c.calls.length === 0 ? (
								<Txt muted style={{ padding: space.l }}>
									No calls yet.
								</Txt>
							) : (
								c.calls.map((call, i) => (
									<Row
										key={call.id}
										divider={i > 0}
										icon={call.urgent ? "alert-circle" : "call-outline"}
										iconColor={call.urgent ? t.danger : undefined}
										title={formatWhen(call.started_at, tz)}
										right={call.urgent ? <Pill label="Urgent" tone="danger" /> : null}
										onPress={() => router.push(`/calls/${encodeURIComponent(call.id)}` as never)}
									/>
								))
							)}
						</RowCard>
					</ScrollView>
				)}
			</Loaded>
			<Sheet visible={editing} title="Edit contact" detail="A name you type here replaces what the caller said." onClose={() => setEditing(false)}>
				<Field label="Name" value={name} onChangeText={setName} maxLength={200} testID="contact-name" />
				<Field label="Notes" value={notes} onChangeText={setNotes} multiline maxLength={4000} testID="contact-notes-input" />
				<Button label="Save" icon="checkmark" onPress={() => void save()} busy={busy} testID="contact-save" />
				<Button label="Cancel" kind="secondary" onPress={() => setEditing(false)} />
			</Sheet>
			{c ? (
				<ComposeSheet
					visible={composing}
					contactId={c.id}
					name={title}
					hasPhone={!!c.phone}
					hasEmail={!!c.email}
					onClose={() => setComposing(false)}
					onDrafted={() => {
						setComposing(false);
						setNotice({ text: "Draft saved. It waits in Approve; nothing goes out until you approve it.", tone: "good" });
						void live.refreshApprovals();
					}}
				/>
			) : null}
		</Screen>
	);
}
