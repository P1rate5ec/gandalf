import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	index,
	jsonb,
	pgTable,
	smallint,
	text,
	timestamp,
	uuid,
} from "drizzle-orm/pg-core";

/*
 * The owner's writing style (migration 0021, D-155). No message is kept here: one row of his own
 * settings, and per message only the features code read from it after customer data was taken out
 * (src/domain/style). Owner-only by the runtime role's allow-list: the public processes may read,
 * never write (src/db/runtime_role.ts). Exported again from schema.ts.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** The most observations kept; older ones are dropped as new ones come. */
export const STYLE_MAX_OBSERVATIONS = 200;

export const writingStyleSettings = pgTable(
	"writing_style_settings",
	{
		/** Always 1: there is one owner and one style. */
		id: smallint("id").primaryKey(),
		/** Off until he turns it on: nothing is learned or applied while it is off. */
		enabled: boolean("enabled").notNull().default(false),
		/** What he set himself (domain/style/profile.ts, overridesSchema). */
		overrides: jsonb("overrides").notNull().default({}),
		updatedAt: ts("updated_at").notNull(),
	},
	(t) => [check("writing_style_settings_one_row", sql`${t.id} = 1`)],
);

export const writingStyleObservations = pgTable(
	"writing_style_observations",
	{
		id: uuid("id").primaryKey(),
		source: text("source").notNull(),
		/** domain/style/extract.ts Features, of text with customer data taken out. */
		features: jsonb("features").notNull(),
		/** From an edit: the common words he took out and those he put in. */
		removed: jsonb("removed").notNull().default([]),
		added: jsonb("added").notNull().default([]),
		createdAt: ts("created_at").notNull(),
	},
	(t) => [
		check(
			"writing_style_observations_source_check",
			sql`${t.source} in ('approved', 'edited', 'sample')`,
		),
		index("writing_style_observations_created_idx").on(t.createdAt),
	],
);
