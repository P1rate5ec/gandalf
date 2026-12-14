import { Platform } from "react-native";

/*
 * How the long lists render (D-172). Measured on the web export with the CPU slowed 4x
 * (docs/mobile/performance.md): React Native's defaults (21 screens of rows kept, 10 rows a batch)
 * spend a frame budget several times over on each batch while flicking a list of a few hundred rows.
 * Fewer screens kept and smaller batches keep each frame short; a phone draws only one screen at a time.
 */
export const LIST_TUNING = {
	initialNumToRender: 12,
	maxToRenderPerBatch: 6,
	updateCellsBatchingPeriod: 40,
	windowSize: 7,
	// Android only: detaching rows off screen helps there and is known to drop rows on iOS.
	removeClippedSubviews: Platform.OS === "android",
} as const;
