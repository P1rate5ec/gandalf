// Test doubles for native modules that have no JavaScript implementation under Jest.

jest.mock("expo-crypto", () => ({
	CryptoDigestAlgorithm: { SHA256: "SHA-256" },
	CryptoEncoding: { HEX: "hex" },
	digestStringAsync: async (_alg: string, data: string) => require("node:crypto").createHash("sha256").update(data, "utf8").digest("hex"),
}));

jest.mock("expo-secure-store", () => {
	const store = new Map<string, string>();
	return {
		WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
		getItemAsync: async (k: string) => store.get(k) ?? null,
		setItemAsync: async (k: string, v: string) => {
			store.set(k, v);
		},
		deleteItemAsync: async (k: string) => {
			store.delete(k);
		},
	};
});

jest.mock("expo-haptics", () => ({
	notificationAsync: async () => {},
	NotificationFeedbackType: { Success: "success", Warning: "warning" },
}));

jest.mock("expo-local-authentication", () => ({
	hasHardwareAsync: async () => true,
	isEnrolledAsync: async () => true,
	authenticateAsync: async () => ({ success: true }),
}));

jest.mock("expo-image-picker", () => ({
	requestCameraPermissionsAsync: async () => ({ granted: true }),
	launchCameraAsync: async () => ({ canceled: true, assets: null }),
	launchImageLibraryAsync: async () => ({ canceled: true, assets: null }),
}));

jest.mock("expo-image-manipulator", () => ({
	SaveFormat: { JPEG: "jpeg", PNG: "png" },
	ImageManipulator: {
		manipulate: () => {
			const ctx = {
				resize: () => ctx,
				renderAsync: async () => ({ saveAsync: async () => ({ uri: "file:///tmp/photo.jpg", width: 2048, height: 1536 }) }),
			};
			return ctx;
		},
	},
}));
