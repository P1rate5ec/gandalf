import type { PendingActionStatus } from "../shared/enums.js";

/** A committing action waiting for the caller's confirmation. Persistence is elsewhere. */
export type PendingAction = {
	id: string;
	call_id: string;
	tool_name: string;
	/** Stable hash of the payload (see stablePayloadHash). */
	payload_hash: string;
	read_back: string;
	status: PendingActionStatus;
	/** Sequence number of the latest caller turn at the moment the read-back was issued. */
	issued_after_caller_seq: number;
	requires_dtmf: boolean;
	expires_at: Date;
	/**
	 * R-05 extended (T-04): the transport reported the read-back as spoken in full
	 * (see services/pending_actions.ts noteReadBackSpoken). Until then nothing confirms.
	 */
	read_back_spoken: boolean;
};
