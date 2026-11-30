/*
 * The phone tables' writer check (security review MINOR-3, F6; D-147 rule 3): run by owner:phone
 * and owner:server at start, through catalogQuery (phone_devices.ts). Owner world only.
 */

/** The tables a row in which is a way to approve as the owner (migration 0020). */
const PHONE_TABLES = ["phone_devices", "phone_pair_codes"] as const;

/**
 * For each phone table, every role that can INSERT, UPDATE, DELETE or TRUNCATE it (by table or
 * column grant, by PUBLIC, through any role it belongs to, with or without inheritance, or
 * through pg_write_all_data), except the table's owner, superusers and the predefined pg_ roles.
 * DELETE and TRUNCATE count (D-147 rule 3): a row in phone_devices, removed or not, is what ends
 * the spoken-yes fallback for tier 2, so deleting it would be a downgrade.
 */
const WRITERS_SQL = `
select c.relname::text as table_name,
  coalesce((
    select array_agg(r.rolname::text order by r.rolname)
    from pg_roles r
    where not r.rolsuper
      and r.oid <> c.relowner
      and left(r.rolname, 3) <> 'pg_'
      and exists (
        select 1 from pg_roles m
        where pg_has_role(r.oid, m.oid, 'MEMBER')
          and (has_any_column_privilege(m.oid, c.oid, 'INSERT')
            or has_any_column_privilege(m.oid, c.oid, 'UPDATE')
            or has_table_privilege(m.oid, c.oid, 'DELETE')
            or has_table_privilege(m.oid, c.oid, 'TRUNCATE'))
      )
  ), array[]::text[]) as writers
from pg_class c
where c.relnamespace = 'public'::regnamespace
  and c.relkind in ('r', 'p')
  and c.relname in (${PHONE_TABLES.map((t) => `'${t}'`).join(", ")})
order by c.relname`;

/**
 * Security review MINOR-3 (and F6, D-147 rule 3): until `pnpm db:grant-runtime` is re-run after migration 0020, the
 * default privileges can give the public or office role write rights on the phone tables,
 * and with that a public-world SQL compromise could plant a device key and sign tier-2
 * approvals, or delete the device rows and turn tier 2 back into a spoken yes. owner:phone and
 * owner:server both run it before they start. The refusal names each such role (never a value); undefined only when no role but
 * the owner can write them. Fails closed: a query that throws or answers an unexpected shape is
 * a refusal.
 */
export async function phoneWritersProblem(
	query: (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>,
	who = "owner:phone",
): Promise<string | undefined> {
	const unreadable = `${who}: could not check who can write the phone tables; refusing to start`;
	let rows: Record<string, unknown>[];
	try {
		rows = await query(WRITERS_SQL, []);
	} catch {
		return unreadable;
	}
	if (!Array.isArray(rows) || rows.length !== PHONE_TABLES.length)
		return unreadable;
	const found: string[] = [];
	for (const [index, table] of PHONE_TABLES.entries()) {
		const row = rows[index];
		const writers = row?.writers;
		if (
			row?.table_name !== table ||
			!Array.isArray(writers) ||
			!writers.every((name) => typeof name === "string")
		)
			return unreadable;
		for (const name of writers as string[])
			found.push(`${name} can write ${table}`);
	}
	if (found.length === 0) return undefined;
	return `${who}: a role other than the owner can write the phone tables (${found.join("; ")}); run pnpm db:grant-runtime for the public and office roles, then start again`;
}
