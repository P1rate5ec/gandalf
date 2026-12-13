import type { ServiceDeps } from "../services/deps.js";
import {
	addStyleSample,
	previewStyle,
	readStyle,
	resetStyle,
	saveStyleOverrides,
	setStyleEnabled,
} from "../services/owner/style.js";
import type { StylePort } from "../services/style_port.js";

/** The owner's writing style for the record pages (D-155): they import none of it. */
export const stylePort = (services: ServiceDeps): StylePort => ({
	read: () => readStyle(services),
	save: async (overrides) => {
		const saved = await saveStyleOverrides(services, overrides);
		return saved.ok
			? saved.value
			: {
					refused:
						saved.error.code === "invalid_input"
							? saved.error.message
							: "These settings cannot be kept.",
				};
	},
	switch: (on) => setStyleEnabled(services, on),
	reset: () => resetStyle(services),
	sample: async (text) => {
		const added = await addStyleSample(services, text);
		return added.ok
			? added.value
			: {
					refused:
						added.error.code === "invalid_input"
							? added.error.message
							: "That sample cannot be used.",
				};
	},
	preview: (text, channel) => previewStyle(services, { text, channel }),
});
