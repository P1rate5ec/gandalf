import { CameraView, useCameraPermissions } from "expo-camera";
import { useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isApiError } from "../api/client";
import { cleanCode, isValidCode, parsePairingQr } from "../api/pairing";
import { DEVICE_NAME_MAX, useSession } from "../session/SessionContext";
import { Button, Card, Icon, Txt } from "../ui/components";
import { radius, space, TAP, useTheme } from "../ui/theme";

const DEFAULT_NAME = Platform.OS === "ios" ? "iPhone" : Platform.OS === "android" ? "Android phone" : "Web preview";

function pairErrorWords(e: unknown): string {
	if (isApiError(e)) {
		if (e.kind === "offline") return "Can't reach that computer. Check the address, and that this phone can reach it (same Wi-Fi or Tailscale).";
		if (e.code === "refused") return "That computer only answers the Gandalf phone app. The web preview can't pair with a real computer.";
		if (e.kind === "local") return e.message;
		if (e.code === "bad_request") return `The computer didn't accept that. Check the code, and keep the phone's name to ${DEVICE_NAME_MAX} letters or fewer.`;
		if (e.kind === "server" && e.status && e.status < 500)
			return "That code is wrong, used, expired or locked. Run pnpm phone:pair on the computer for a new one.";
		return e.message;
	}
	return "Pairing didn't work. Try again.";
}

export default function PairScreen() {
	const t = useTheme();
	const insets = useSafeAreaInsets();
	const { pair, mock, unpairNote } = useSession();
	const [mode, setMode] = useState<"choose" | "scan" | "type">("choose");
	const [url, setUrl] = useState("");
	const [code, setCode] = useState("");
	const [name, setName] = useState(DEFAULT_NAME);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [permission, requestPermission] = useCameraPermissions();
	const scanned = useRef(false);

	const go = async (u: string, c: string) => {
		setError(null);
		const cleaned = cleanCode(c);
		if (!u.trim()) return setError("Type the computer's address, as shown by pnpm phone:pair.");
		if (!isValidCode(cleaned)) return setError("The code is 8 letters or numbers, like ABCD-EFGH, as shown on the computer. It never has I, O, 0 or 1.");
		setBusy(true);
		try {
			await pair(u, cleaned, name.trim().slice(0, DEVICE_NAME_MAX) || DEFAULT_NAME);
		} catch (e) {
			setError(pairErrorWords(e));
			scanned.current = false;
		} finally {
			setBusy(false);
		}
	};

	const onScan = (data: string) => {
		if (scanned.current || busy) return;
		const info = parsePairingQr(data);
		if (!info) {
			setError("That isn't a Gandalf pairing code. Scan the code shown by pnpm phone:pair.");
			return;
		}
		scanned.current = true;
		setUrl(info.url);
		setCode(info.code);
		void go(info.url, info.code);
	};

	const inputStyle = [styles.input, { color: t.text, backgroundColor: t.card, borderColor: t.border }];

	return (
		<KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.bg }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
			<ScrollView
				contentContainerStyle={{ paddingTop: insets.top + space.xxl, paddingBottom: insets.bottom + space.xxl, paddingHorizontal: space.xl, gap: space.l }}
				keyboardShouldPersistTaps="handled"
			>
				<View style={[styles.logo, { backgroundColor: t.primary }]}>
					<Icon name="sparkles" size={36} color={t.onPrimary} />
				</View>
				<Txt variant="hero" accessibilityRole="header">
					Connect to your computer
				</Txt>
				<Txt muted>
					Gandalf runs on your computer. This phone is its remote control. On the computer, run <Txt style={{ fontWeight: "700" }}>pnpm phone:pair</Txt> and it
					shows a code that works once, for 10 minutes.
				</Txt>

				{unpairNote ? (
					<View style={[styles.error, { backgroundColor: t.accentSoft }]} accessibilityRole="alert" testID="unpair-note">
						<Txt>{unpairNote}</Txt>
					</View>
				) : null}

				{error ? (
					<View style={[styles.error, { backgroundColor: t.dangerSoft }]} accessibilityRole="alert" testID="pair-error">
						<Txt color={t.danger}>{error}</Txt>
					</View>
				) : null}

				{mode === "choose" ? (
					<View style={{ gap: space.m }}>
						<Button label="Scan the code" icon="qr-code-outline" onPress={() => setMode("scan")} testID="pair-scan" />
						<Button label="Type it in" kind="secondary" icon="keypad-outline" onPress={() => setMode("type")} testID="pair-type" />
					</View>
				) : null}

				{mode === "scan" ? (
					<View style={{ gap: space.m }}>
						{Platform.OS === "web" ? (
							<Card>
								<Txt muted>Scanning works in the phone app. In this preview, type the code in.</Txt>
							</Card>
						) : !permission ? null : !permission.granted ? (
							<Card>
								<Txt>Gandalf needs the camera only to read the pairing code.</Txt>
								<Button label="Allow the camera" onPress={() => void requestPermission()} />
							</Card>
						) : (
							<View style={[styles.camera, { borderColor: t.primary }]}>
								<CameraView
									style={StyleSheet.absoluteFill}
									facing="back"
									barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
									onBarcodeScanned={busy ? undefined : (r) => onScan(r.data)}
									accessibilityLabel="Camera. Point it at the code on your computer's screen."
								/>
							</View>
						)}
						<Button label="Type it in instead" kind="ghost" onPress={() => setMode("type")} />
					</View>
				) : null}

				{mode === "type" ? (
					<View style={{ gap: space.m }}>
						<Txt variant="small" muted>
							Computer address
						</Txt>
						<TextInput
							value={url}
							onChangeText={setUrl}
							placeholder="e.g. office-mac.tailnet.ts.net"
							placeholderTextColor={t.muted}
							autoCapitalize="none"
							autoCorrect={false}
							keyboardType="url"
							style={inputStyle}
							accessibilityLabel="Computer address"
							testID="pair-url"
						/>
						<Txt variant="small" muted>
							Pairing code
						</Txt>
						<TextInput
							value={code}
							onChangeText={(v) => setCode(v.toUpperCase())}
							placeholder="ABCD-EFGH"
							placeholderTextColor={t.muted}
							autoCapitalize="characters"
							autoCorrect={false}
							maxLength={12}
							style={[inputStyle, code ? styles.code : null]}
							accessibilityLabel="Pairing code"
							testID="pair-code"
						/>
						<Txt variant="small" muted>
							Name for this phone
						</Txt>
						<TextInput
							value={name}
							onChangeText={(v) => setName(v.slice(0, DEVICE_NAME_MAX))}
							maxLength={DEVICE_NAME_MAX}
							style={inputStyle}
							accessibilityLabel="Name for this phone"
							placeholderTextColor={t.muted}
							testID="pair-name"
						/>
						<Button label="Connect" icon="link" onPress={() => void go(url, code)} busy={busy} testID="pair-connect" />
						<Button label="Scan instead" kind="ghost" onPress={() => setMode("scan")} />
					</View>
				) : null}

				{mock ? (
					<Card tone="accent">
						<Txt variant="heading">Practice mode</Txt>
						<Txt muted>
							This build has no computer behind it. Use any name as the address (like office.ts.net) and any 8-character code to look around with made-up data.
						</Txt>
					</Card>
				) : null}

				<View>
					<Txt variant="small" muted>
						The phone keeps its key in this phone's secure storage. Nothing about your business is stored on the phone.
					</Txt>
				</View>
			</ScrollView>
		</KeyboardAvoidingView>
	);
}

const styles = StyleSheet.create({
	logo: { width: 72, height: 72, borderRadius: 22, alignItems: "center", justifyContent: "center" },
	input: { minHeight: TAP, borderRadius: radius.m, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.l, fontSize: 17 },
	code: { fontSize: 24, letterSpacing: 6, fontWeight: "700", textAlign: "center" },
	camera: { height: 300, borderRadius: radius.l, overflow: "hidden", borderWidth: 3 },
	error: { padding: space.m, borderRadius: radius.s },
});
