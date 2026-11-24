import type { ComputerAction } from "../../domain/computer_use/policy.js";
import type { ComputerDriver, ScreenView } from "./port.js";

/** A pretend desktop: it records what it was told and touches nothing. Always says so. */
export class SimulatedComputer implements ComputerDriver {
	readonly kind = "simulated" as const;
	readonly #done: string[] = [];
	#url: string | null = null;

	async open(url: string): Promise<void> {
		this.#url = url;
		this.#done.push("opened a page (simulated)");
	}

	async read(): Promise<ScreenView> {
		return {
			title: "SIMULATED screen: nothing here is real",
			url: this.#url,
			text: this.#done.slice(-20).join("\n"),
		};
	}

	async act(action: ComputerAction): Promise<string> {
		this.#done.push(`${action.name} (simulated)`);
		return "SIMULATED: nothing was really done";
	}

	async close(): Promise<void> {}
}
