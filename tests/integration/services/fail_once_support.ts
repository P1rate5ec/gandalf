// Wave 2 task 13, fix round 1 (ruling Q): a crash-shaped failure injected in the database, not in
// the code under test. A trigger makes the NEXT write to `tasks` (insert or update) raise once;
// the counter is a sequence, which a rolled-back transaction does not undo, so the failure
// happens exactly once and every later write succeeds. Raising the owner task is the last step
// of every settle, so a failure there shows whether the close and the settle are one unit.
import { type SQL, sql } from "drizzle-orm";

interface Executes {
	execute(query: SQL): Promise<unknown>;
}

export const INJECTED = "task 13 injected failure";

/** Arms a one-shot failure of the next tasks write in this database. */
export async function failNextTaskWrite(db: Executes): Promise<void> {
	await db.execute(sql.raw("create sequence if not exists t13_fail_once"));
	await db.execute(
		sql.raw(`create or replace function t13_fail_once() returns trigger as $$
begin
	if nextval('t13_fail_once') = 1 then
		raise exception '${INJECTED}';
	end if;
	return new;
end
$$ language plpgsql`),
	);
	await db.execute(
		sql.raw(`create trigger t13_fail_once before insert or update on tasks
for each row execute function t13_fail_once()`),
	);
}
