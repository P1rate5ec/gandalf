import { type Running, sendingWords } from "../../domain/heartbeat/words.js";
import { note } from "./components.js";
import { html, type SafeHtml } from "./html.js";

/** Whether the clock runs and whether anything is sent. Colour always comes with the words. */
export function clockStrip(running: Running): SafeHtml {
	const { clock, sending } = running;
	return html`${note(clock.text, clock.tone === "warning" ? "copper" : "neutral")}${note(sendingWords(sending), "neutral")}`;
}
