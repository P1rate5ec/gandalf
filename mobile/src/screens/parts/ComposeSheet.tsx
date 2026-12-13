import { useState } from "react";
import type { WrittenChannel } from "../../api/types";
import { containsCardNumber } from "../../lib/format";
import { refusalWords } from "../../lib/refusals";
import { useSession } from "../../session/SessionContext";
import { Button, Chips, Field, Sheet, Txt } from "../../ui/components";
import { useTheme } from "../../ui/theme";

/**
 * "New message" to a contact. It is only a draft: the computer puts it in Approve, and nothing goes
 * out until the owner approves those exact words (contract v2, `POST /inbox/:contact_id/draft`).
 */
export function ComposeSheet({
	visible,
	contactId,
	name,
	hasPhone,
	hasEmail,
	onClose,
	onDrafted,
}: {
	visible: boolean;
	contactId: string;
	name: string;
	hasPhone: boolean;
	hasEmail: boolean;
	onClose: () => void;
	onDrafted: (approvalId: string) => void;
}) {
	const t = useTheme();
	const { api } = useSession();
	const [channel, setChannel] = useState<WrittenChannel>(hasPhone || !hasEmail ? "sms" : "email");
	const [body, setBody] = useState("");
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const card = containsCardNumber(body);

	const save = async () => {
		setBusy(true);
		setProblem(null);
		try {
			const r = await api.draftMessage(contactId, channel, body.trim());
			setBody("");
			onDrafted(r.approval_id);
		} catch (e) {
			setProblem(refusalWords(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Sheet visible={visible} title={`Message ${name}`} detail="This makes a draft. It waits in Approve and goes out only when you approve it." onClose={onClose}>
			<Chips
				label="Send by"
				value={channel}
				onChange={setChannel}
				testID="compose-channel"
				options={[
					{ value: "sms", label: hasPhone ? "Text" : "Text (no number)" },
					{ value: "email", label: hasEmail ? "Email" : "Email (no address)" },
				]}
			/>
			<Field label="Message" value={body} onChangeText={setBody} multiline maxLength={4000} placeholder="Write the message…" testID="compose-body" />
			{card ? <Txt color={t.danger}>A card number is never written in a message.</Txt> : null}
			{problem ? (
				<Txt color={t.danger} testID="compose-problem">
					{problem}
				</Txt>
			) : null}
			<Button label="Save draft for approval" icon="create-outline" onPress={() => void save()} busy={busy} disabled={!body.trim() || card} testID="compose-save" />
			<Button label="Cancel" kind="secondary" onPress={onClose} />
		</Sheet>
	);
}
