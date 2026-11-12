import { randomUUID } from "node:crypto";
import type { IdGenerator } from "./port.js";

export class RandomIdGenerator implements IdGenerator {
	uuid(): string {
		return randomUUID();
	}
}
