/**
 * D-190: how long a web chat the owner has taken over stays open with nothing from either side
 * (no message from the visitor, no line of the owner's that reached the chat). The brain's idle
 * sweep and the owner's live feed both use it, so the two agree on when a held chat is over.
 * A chat nobody holds keeps the 15 minute limit.
 */
export const HELD_CHAT_IDLE_MS = 4 * 60 * 60_000;
