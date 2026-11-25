import { type OpenSessionOptions, openSession } from "./client.js";

/*
 * An advisory lock held by one dedicated session (F-02): whoever holds it is the one clock of this
 * database. The session is one checked-out connection that never reconnects, and it is asked
 * whether it still has the lock; having once taken it proves nothing.
 */

export interface SessionLock {
	/** Whether this very session holds the lock now; false when that cannot be asked. */
	held(): Promise<boolean>;
	/** Lets the lock go and closes the session; safe on a session that is gone. */
	release(): Promise<void>;
}

interface LockKey {
	readonly namespace: number;
	readonly key: number;
}

/** "NCLK". Two keys of this database's own advisory locks. */
export const FOLLOW_UP_CLOCK_LOCK = { namespace: 0x4e43_4c4b, key: 1 } as const;

const TAKE =
	"select pg_catalog.pg_try_advisory_lock($1::pg_catalog.int4, $2::pg_catalog.int4) as got";
const RELEASE =
	"select pg_catalog.pg_advisory_unlock($1::pg_catalog.int4, $2::pg_catalog.int4)";
/* This backend, in this database, the two-key kind (objsubid 2): a pooler that swapped the
   backend, another session's lock and a one-key lock with the same numbers are all "no". */
const HELD = `select 1 from pg_catalog.pg_locks l
	where l.locktype = 'advisory' and l.granted
	and l.pid = pg_catalog.pg_backend_pid()
	and l.database = (select d.oid from pg_catalog.pg_database d where d.datname = pg_catalog.current_database())
	and l.classid = $1::pg_catalog.int8::pg_catalog.oid
	and l.objid = $2::pg_catalog.int8::pg_catalog.oid
	and l.objsubid = 2`;

/** undefined: another session has it. */
export async function takeSessionLock(
	options: OpenSessionOptions,
	lock: LockKey,
): Promise<SessionLock | undefined> {
	const session = await openSession(options);
	const keys = [lock.namespace, lock.key];
	const close = () => session.close().catch(() => undefined);
	try {
		const { rows } = await session.query(TAKE, keys);
		if (rows[0]?.got !== true) {
			await close();
			return undefined;
		}
	} catch (error) {
		await close();
		throw error;
	}
	return {
		held: async () => {
			try {
				return (await session.query(HELD, keys)).rows.length > 0;
			} catch {
				return false;
			}
		},
		release: async () => {
			// Said to the server first, so that the next clock does not wait for a socket to close.
			await session.query(RELEASE, keys).catch(() => undefined);
			await close();
		},
	};
}
