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
	notificationAsync: jest.fn(async () => {}),
	impactAsync: jest.fn(async () => {}),
	selectionAsync: jest.fn(async () => {}),
	NotificationFeedbackType: { Success: "success", Warning: "warning" },
	ImpactFeedbackStyle: { Light: "light", Medium: "medium" },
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

// Lane pushvoice (D-158): push and recording have no JavaScript implementation under Jest. Each test
// file can change what these answer through `require("expo-notifications")` / `require("expo-audio")`.
jest.mock("expo-notifications", () => ({
	AndroidImportance: { MAX: 5, HIGH: 4, DEFAULT: 3 },
	IosAuthorizationStatus: { NOT_DETERMINED: 0, DENIED: 1, AUTHORIZED: 2, PROVISIONAL: 3 },
	setNotificationHandler: jest.fn(),
	setNotificationChannelAsync: jest.fn(async () => null),
	getPermissionsAsync: jest.fn(async () => ({ granted: false, ios: { status: 0 } })),
	requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
	getExpoPushTokenAsync: jest.fn(async () => ({ type: "expo", data: "ExponentPushToken[testtesttesttest]" })),
	addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
	addPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
	getLastNotificationResponseAsync: jest.fn(async () => null),
	clearLastNotificationResponse: jest.fn(),
}));

jest.mock("expo-audio", () => {
	const recorder = {
		uri: "file:///tmp/ExpoAudio/voice.wav" as string | null,
		prepareToRecordAsync: jest.fn(async () => {}),
		record: jest.fn(),
		stop: jest.fn(async () => {}),
	};
	return {
		AudioQuality: { MIN: 0, LOW: 32, MEDIUM: 64, HIGH: 96, MAX: 127 },
		IOSOutputFormat: { LINEARPCM: "lpcm", MPEG4AAC: "aac " },
		__recorder: recorder,
		useAudioRecorder: () => recorder,
		getRecordingPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
		requestRecordingPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
		setAudioModeAsync: jest.fn(async () => {}),
		createAudioPlayer: jest.fn(() => ({ play: jest.fn(), pause: jest.fn(), remove: jest.fn(), addListener: jest.fn() })),
	};
});
