/** Source of identifiers, so tests can be deterministic. */
export interface IdGenerator {
	uuid(): string;
}
