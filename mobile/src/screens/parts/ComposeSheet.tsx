import { useState } from "react";
import type { WrittenChannel } from "../../api/types";
import { containsCardNumber } from "../../lib/format";
import { refusalWords } from "../../lib/refusals";
import { QUEUED_WORDS, useField } from "../../offline/FieldContext";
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
	const field = useField();
	const [channel, setChannel] = useState<WrittenChannel>(hasPhone || !hasEmail ? "sms" : "email");
	const [body, setBody] = useState("");
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const card = containsCardNumber(body);

	const save = async () => {
		setBusy(true);
		setProblem(null);
		try {
			// Lane field (D-168): a draft is safe to keep for later; it still waits for approval.
			const out = await field.run({ kind: "draft", contact_id: contactId, name, channel, body: body.trim() });
			setBody("");
			if (out.sent) onDrafted((out.result as { approval_id: string }).approval_id);
			else setProblem(`${QUEUED_WORDS} It will then wait in Approve.`);
		} catch (e) {
			setProblem(refusalWords(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Sheet
			visible={visible}
			title={`Message ${name}`}
			detail="This makes a draft. It waits in Approve and goes out only when you approve it."
			onClose={onClose}
		>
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
			<Button
				label="Save draft for approval"
				icon="create-outline"
				onPress={() => void save()}
				busy={busy}
				disabled={!body.trim() || card}
				testID="compose-save"
			/>
			<Button label="Cancel" kind="secondary" onPress={onClose} />
		</Sheet>
	);
}
