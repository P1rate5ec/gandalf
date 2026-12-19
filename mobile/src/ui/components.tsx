import Ionicons from "@expo/vector-icons/Ionicons";
import { useRouter } from "expo-router";
import type { ComponentProps, ReactNode } from "react";
import {
	ActivityIndicator,
	KeyboardAvoidingView,
	Modal,
	Platform,
	Pressable,
	ScrollView,
	type StyleProp,
	StyleSheet,
	Text,
	TextInput,
	type TextInputProps,
	type TextProps,
	View,
	type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isApiError } from "../api/client";
import { haptic } from "../lib/haptics";
import { useSession } from "../session/SessionContext";
import { PressableScale } from "./motion";
import { type Palette, radius, space, TAP, type as typo, useTheme } from "./theme";

export type IconName = ComponentProps<typeof Ionicons>["name"];

export function Icon({ name, size = 22, color }: { name: IconName; size?: number; color?: string }) {
	const t = useTheme();
	return <Ionicons name={name} size={size} color={color ?? t.text} accessibilityElementsHidden importantForAccessibility="no" />;
}

type Variant = keyof typeof typo;
export function Txt({ variant = "body", muted, color, style, ...rest }: TextProps & { variant?: Variant; muted?: boolean; color?: string }) {
	const t = useTheme();
	return <Text {...rest} style={[typo[variant], { color: color ?? (muted ? t.muted : t.text) }, style]} />;
}

/** Shown on every screen while the computer can't really send anything: a slim, quiet pill. */
export function SimulationBanner() {
	const { me } = useSession();
	const t = useTheme();
	if (!me?.simulation) return null;
	return (
		<View style={styles.simWrap}>
			<View
				accessibilityRole="alert"
				accessibilityLabel="Simulation. Nothing real is sent."
				style={[styles.sim, { backgroundColor: t.sim }]}
				testID="simulation-banner"
			>
				<Icon name="flask-outline" size={13} color={t.onSim} />
				<Txt variant="tiny" color={t.onSim} numberOfLines={1} style={{ fontWeight: "500", letterSpacing: 0.1 }}>
					Simulation: nothing real is sent
				</Txt>
			</View>
		</View>
	);
}

/** A round icon button with a spoken name (menu, stop, plus). */
export function IconButton({
	icon,
	label,
	onPress,
	hint,
	color,
	background,
	size = 44,
	iconSize = 22,
	testID,
	disabled,
}: {
	icon: IconName;
	label: string;
	onPress: () => void;
	hint?: string;
	color?: string;
	background?: string;
	size?: number;
	iconSize?: number;
	testID?: string;
	disabled?: boolean;
}) {
	const t = useTheme();
	return (
		<PressableScale
			scaleTo={0.9}
			onPress={onPress}
			disabled={disabled}
			accessibilityRole="button"
			accessibilityLabel={label}
			accessibilityHint={hint}
			accessibilityState={{ disabled: !!disabled }}
			hitSlop={6}
			testID={testID}
			style={({ pressed }) => [
				styles.iconButton,
				{ width: size, height: size, backgroundColor: pressed ? t.cardAlt : (background ?? "transparent"), opacity: disabled ? 0.45 : 1 },
			]}
		>
			<Icon name={icon} size={iconSize} color={color ?? t.text} />
		</PressableScale>
	);
}

/** Top of every screen: safe area, simulation banner, a big title and an optional back button. */
export function ScreenHeader({
	title,
	back,
	right,
	subtitle,
	left,
}: {
	title: string;
	back?: boolean;
	right?: ReactNode;
	subtitle?: string;
	left?: ReactNode;
}) {
	const insets = useSafeAreaInsets();
	const t = useTheme();
	const router = useRouter();
	return (
		<View style={{ paddingTop: insets.top, backgroundColor: t.bg }}>
			<SimulationBanner />
			<View style={styles.header}>
				{left}
				{back ? (
					<PressableScale
						scaleTo={0.9}
						onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
						accessibilityRole="button"
						accessibilityLabel="Back"
						hitSlop={8}
						style={({ pressed }) => [styles.back, { backgroundColor: pressed ? t.cardAlt : t.card }]}
					>
						<Icon name="chevron-back" size={24} color={t.text} />
					</PressableScale>
				) : null}
				<View style={{ flex: 1 }}>
					<Txt variant={back ? "title" : "hero"} accessibilityRole="header" numberOfLines={2}>
						{title}
					</Txt>
					{subtitle ? (
						<Txt variant="small" muted numberOfLines={1}>
							{subtitle}
						</Txt>
					) : null}
				</View>
				{right}
			</View>
		</View>
	);
}

export function Screen({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
	const t = useTheme();
	return <View style={[{ flex: 1, backgroundColor: t.bg }, style]}>{children}</View>;
}

export function Card({ children, style, tone }: { children: ReactNode; style?: StyleProp<ViewStyle>; tone?: "accent" | "danger" | "plain" }) {
	const t = useTheme();
	const bg = tone === "accent" ? t.accentSoft : tone === "danger" ? t.dangerSoft : t.card;
	return <View style={[styles.card, { backgroundColor: bg }, style]}>{children}</View>;
}

type ButtonKind = "primary" | "secondary" | "danger" | "ghost" | "good";
function buttonColors(t: Palette, kind: ButtonKind) {
	switch (kind) {
		case "primary":
			return { bg: t.primary, fg: t.onPrimary, border: t.primary };
		case "good":
			return { bg: t.goodSoft, fg: t.good, border: t.goodSoft };
		case "danger":
			return { bg: t.danger, fg: t.onDanger, border: t.danger };
		case "secondary":
			return { bg: t.cardAlt, fg: t.text, border: t.cardAlt };
		default:
			return { bg: "transparent", fg: t.text, border: "transparent" };
	}
}

export function Button({
	label,
	onPress,
	kind = "primary",
	icon,
	disabled,
	busy,
	style,
	accessibilityLabel,
	accessibilityHint,
	testID,
}: {
	label: string;
	onPress: () => void;
	accessibilityHint?: string;
	kind?: ButtonKind;
	icon?: IconName;
	disabled?: boolean;
	busy?: boolean;
	style?: StyleProp<ViewStyle>;
	accessibilityLabel?: string;
	testID?: string;
}) {
	const t = useTheme();
	const off = disabled || busy;
	// A disabled main button steps back to a quiet surface instead of a dimmed block of ink.
	const quiet = !!disabled && !busy && (kind === "primary" || kind === "good");
	const c = quiet ? { bg: t.cardAlt, fg: t.muted, border: t.cardAlt } : buttonColors(t, kind);
	return (
		<PressableScale
			onPress={onPress}
			disabled={off}
			accessibilityRole="button"
			accessibilityLabel={accessibilityLabel ?? label}
			accessibilityHint={accessibilityHint}
			accessibilityState={{ disabled: !!off, busy: !!busy }}
			testID={testID}
			style={({ pressed }) => [styles.button, { backgroundColor: c.bg, borderColor: c.border, opacity: quiet ? 1 : off ? 0.5 : pressed ? 0.88 : 1 }, style]}
		>
			{busy ? <ActivityIndicator color={c.fg} /> : icon ? <Icon name={icon} size={20} color={c.fg} /> : null}
			<Txt variant="heading" color={c.fg}>
				{label}
			</Txt>
		</PressableScale>
	);
}

export function Pill({ label, tone = "plain" }: { label: string; tone?: "plain" | "accent" | "danger" | "good" | "primary" | "sim" }) {
	const t = useTheme();
	const map = {
		plain: [t.cardAlt, t.muted],
		accent: [t.accentSoft, t.accentInk],
		danger: [t.dangerSoft, t.danger],
		good: [t.goodSoft, t.good],
		primary: [t.primarySoft, t.text],
		sim: [t.sim, t.onSim],
	} as const;
	const [bg, fg] = map[tone];
	return (
		<View style={[styles.pill, { backgroundColor: bg }]}>
			<Txt variant="tiny" color={fg}>
				{label}
			</Txt>
		</View>
	);
}

export function SectionTitle({ children, right }: { children: string; right?: ReactNode }) {
	return (
		<View style={styles.sectionTitle}>
			<Txt variant="tiny" muted accessibilityRole="header" style={{ textTransform: "uppercase" }}>
				{children}
			</Txt>
			{right}
		</View>
	);
}

/** A tappable list row with big target, icon, title, detail and a chevron. */
export function Row({
	title,
	detail,
	right,
	icon,
	iconColor,
	onPress,
	accessibilityLabel,
	accessibilityHint,
	testID,
	bold,
	divider,
}: {
	title: string;
	detail?: string | null;
	right?: ReactNode;
	icon?: IconName;
	iconColor?: string;
	onPress?: () => void;
	accessibilityLabel?: string;
	accessibilityHint?: string;
	testID?: string;
	bold?: boolean;
	/** Hairline above the row: pass for every row but the first in a group. */
	divider?: boolean;
}) {
	const t = useTheme();
	const body = (
		<>
			{icon ? (
				<View style={[styles.rowIcon, { backgroundColor: t.primarySoft }]}>
					<Icon name={icon} size={19} color={iconColor ?? t.text} />
				</View>
			) : null}
			<View style={{ flex: 1, gap: 2 }}>
				<Txt variant="body" style={bold ? { fontWeight: "700" } : undefined} numberOfLines={2}>
					{title}
				</Txt>
				{detail ? (
					<Txt variant="small" muted numberOfLines={2}>
						{detail}
					</Txt>
				) : null}
			</View>
			{right}
			{onPress ? <Icon name="chevron-forward" size={18} color={t.muted} /> : null}
		</>
	);
	const line = divider ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator } : null;
	if (!onPress) return <View style={[styles.row, line]}>{body}</View>;
	return (
		<PressableScale
			scaleTo={0.98}
			onPress={onPress}
			accessibilityRole="button"
			accessibilityLabel={accessibilityLabel ?? [title, detail].filter(Boolean).join(". ")}
			accessibilityHint={accessibilityHint}
			testID={testID}
			style={({ pressed }) => [styles.row, line, { backgroundColor: pressed ? t.cardAlt : "transparent" }]}
		>
			{body}
		</PressableScale>
	);
}

export function LoadingView({ label = "Loading…" }: { label?: string }) {
	const t = useTheme();
	return (
		<View style={styles.center} accessibilityLabel={label}>
			<ActivityIndicator size="large" color={t.muted} />
			<Txt muted>{label}</Txt>
		</View>
	);
}

export function EmptyView({ icon = "checkmark-done-outline", title, detail }: { icon?: IconName; title: string; detail?: string }) {
	const t = useTheme();
	return (
		<View style={styles.center}>
			<View style={[styles.bigIcon, { backgroundColor: t.card }]}>
				<Icon name={icon} size={30} color={t.muted} />
			</View>
			<Txt variant="heading" style={{ textAlign: "center" }}>
				{title}
			</Txt>
			{detail ? (
				<Txt muted style={{ textAlign: "center" }}>
					{detail}
				</Txt>
			) : null}
		</View>
	);
}

/** Error with a retry. Offline gets its own words; 401 never lands here (it goes to pairing). */
export function ErrorView({ error, onRetry }: { error: unknown; onRetry: () => void }) {
	const t = useTheme();
	const offline = isApiError(error) && error.kind === "offline";
	const title = offline ? "Can't reach your computer" : "Something went wrong";
	const detail = offline
		? "Check the computer is on and this phone has internet. Your data is safe on the computer."
		: isApiError(error)
			? error.message
			: "The app hit a problem. Try again.";
	return (
		<View style={styles.center} accessibilityRole="alert">
			<View style={[styles.bigIcon, { backgroundColor: t.dangerSoft }]}>
				<Icon name={offline ? "cloud-offline-outline" : "alert-circle-outline"} size={30} color={t.danger} />
			</View>
			<Txt variant="heading" style={{ textAlign: "center" }}>
				{title}
			</Txt>
			<Txt muted style={{ textAlign: "center" }}>
				{detail}
			</Txt>
			<Button label="Try again" icon="refresh" onPress={onRetry} style={{ alignSelf: "stretch", marginTop: space.s }} />
		</View>
	);
}

/** A bottom sheet asking to confirm something consequential. */
export function ConfirmSheet({
	visible,
	title,
	detail,
	confirmLabel,
	onConfirm,
	onCancel,
	busy,
	danger,
}: {
	visible: boolean;
	title: string;
	detail: string;
	confirmLabel: string;
	onConfirm: () => void;
	onCancel: () => void;
	busy?: boolean;
	danger?: boolean;
}) {
	const t = useTheme();
	const insets = useSafeAreaInsets();
	return (
		<Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel}>
			<Pressable style={[styles.scrim, { backgroundColor: t.scrim }]} onPress={onCancel} accessibilityLabel="Close" accessibilityRole="button" />
			<View style={[styles.sheet, { backgroundColor: t.card, paddingBottom: insets.bottom + space.l, borderColor: t.border }]} accessibilityViewIsModal>
				<View style={[styles.grabber, { backgroundColor: t.border }]} />
				<Txt variant="title" accessibilityRole="header">
					{title}
				</Txt>
				<Txt muted>{detail}</Txt>
				<Button label={confirmLabel} kind={danger ? "danger" : "primary"} onPress={onConfirm} busy={!!busy} testID="confirm-sheet-yes" />
				<Button label="Cancel" kind="secondary" onPress={onCancel} />
			</View>
		</Modal>
	);
}

/** Loading, then an error with retry, then the content. */
export function Loaded<T>({
	r,
	children,
}: {
	r: { loading: boolean; data: T | null; error: unknown; reload: () => Promise<void> };
	children: (data: T) => ReactNode;
}) {
	if (r.loading) return <LoadingView />;
	if (r.data === null) return <ErrorView error={r.error} onRetry={() => void r.reload()} />;
	return <>{children(r.data)}</>;
}

/** A card of rows (the usual list look). */
export function RowCard({ children }: { children: ReactNode }) {
	return (
		<View style={{ paddingHorizontal: space.l }}>
			<Card style={{ padding: 0, gap: 0, overflow: "hidden", borderRadius: radius.m }}>{children}</Card>
		</View>
	);
}

/** A bottom sheet holding a small form (amount, channel, words). */
export function Sheet({
	visible,
	title,
	detail,
	children,
	onClose,
}: {
	visible: boolean;
	title: string;
	detail?: string;
	children: ReactNode;
	onClose: () => void;
}) {
	const t = useTheme();
	const insets = useSafeAreaInsets();
	return (
		<Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
			<KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
				<Pressable style={[styles.scrim, { backgroundColor: t.scrim }]} onPress={onClose} accessibilityLabel="Close" accessibilityRole="button" />
				<View
					style={[styles.sheet, { backgroundColor: t.card, paddingBottom: insets.bottom + space.l, borderColor: t.border, maxHeight: "88%" }]}
					accessibilityViewIsModal
				>
					<View style={[styles.grabber, { backgroundColor: t.border }]} />
					<Txt variant="title" accessibilityRole="header">
						{title}
					</Txt>
					{detail ? <Txt muted>{detail}</Txt> : null}
					<ScrollView contentContainerStyle={{ gap: space.m }} keyboardShouldPersistTaps="handled">
						{children}
					</ScrollView>
				</View>
			</KeyboardAvoidingView>
		</Modal>
	);
}

/** A labelled text field. */
export function Field({ label, style, ...rest }: TextInputProps & { label: string }) {
	const t = useTheme();
	return (
		<View style={{ gap: 4 }}>
			<Txt variant="small" muted>
				{label}
			</Txt>
			<TextInput
				placeholderTextColor={t.muted}
				accessibilityLabel={label}
				{...rest}
				style={[
					styles.field,
					{ color: t.text, backgroundColor: t.cardAlt, borderColor: t.border },
					rest.multiline ? { minHeight: 96, textAlignVertical: "top", paddingTop: 12 } : null,
					style,
				]}
			/>
		</View>
	);
}

/** Pick one of a few choices: big chips that wrap. */
export function Chips<T extends string>({
	label,
	options,
	value,
	onChange,
	testID,
}: {
	label?: string;
	options: { value: T; label: string }[];
	value: T;
	onChange: (v: T) => void;
	testID?: string;
}) {
	const t = useTheme();
	return (
		<View style={{ gap: 4 }}>
			{label ? (
				<Txt variant="small" muted>
					{label}
				</Txt>
			) : null}
			<View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.s }} accessibilityRole="radiogroup">
				{options.map((o) => {
					const on = o.value === value;
					return (
						<PressableScale
							key={o.value}
							onPress={() => {
								if (!on) haptic("select");
								onChange(o.value);
							}}
							accessibilityRole="radio"
							accessibilityState={{ selected: on }}
							accessibilityLabel={o.label}
							testID={testID ? `${testID}-${o.value}` : undefined}
							style={[styles.chip, { backgroundColor: on ? t.primary : t.cardAlt, borderColor: on ? t.primary : t.cardAlt }]}
						>
							<Txt variant="small" color={on ? t.onPrimary : t.text} style={{ fontWeight: "700" }}>
								{o.label}
							</Txt>
						</PressableScale>
					);
				})}
			</View>
		</View>
	);
}

/** A one-line result or refusal under the header. */
export function Notice({ text, tone, testID }: { text: string; tone: "good" | "danger" | "plain"; testID?: string }) {
	const t = useTheme();
	return (
		<View
			accessibilityRole="alert"
			accessibilityLiveRegion="polite"
			style={[styles.notice, { backgroundColor: tone === "good" ? t.goodSoft : tone === "danger" ? t.dangerSoft : t.cardAlt }]}
			testID={testID ?? "notice"}
		>
			<Txt color={tone === "good" ? t.good : tone === "danger" ? t.danger : t.text}>{text}</Txt>
		</View>
	);
}

/** Label and value on one line, for facts on a detail screen. */
export function Fact({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
	return (
		<View style={{ flexDirection: "row", justifyContent: "space-between", gap: space.m }} accessible accessibilityLabel={`${label}: ${value}`}>
			<Txt muted>{label}</Txt>
			<Txt style={[{ flexShrink: 1, textAlign: "right" }, strong ? { fontWeight: "700" } : null]}>{value}</Txt>
		</View>
	);
}

export const styles = StyleSheet.create({
	field: { minHeight: TAP, borderRadius: radius.s, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: space.m, fontSize: 17 },
	chip: { minHeight: 44, borderRadius: radius.pill, borderWidth: 1, paddingHorizontal: space.l, alignItems: "center", justifyContent: "center" },
	notice: { marginHorizontal: space.l, marginBottom: space.s, padding: space.m, borderRadius: radius.s },
	simWrap: { alignItems: "center", paddingTop: space.xs },
	sim: { flexDirection: "row", alignItems: "center", gap: 5, paddingVertical: 3, paddingHorizontal: space.m, borderRadius: radius.pill },
	iconButton: { borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
	header: {
		flexDirection: "row",
		alignItems: "center",
		gap: space.m,
		paddingHorizontal: space.l,
		paddingTop: space.s,
		paddingBottom: space.m,
		minHeight: TAP + space.s,
	},
	back: { width: 40, height: 40, borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
	card: { borderRadius: radius.m, padding: space.l, gap: space.s },
	button: {
		minHeight: TAP,
		borderRadius: radius.pill,
		borderWidth: 1,
		paddingHorizontal: space.xl,
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "center",
		gap: space.s,
	},
	pill: { borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 3, alignSelf: "flex-start" },
	sectionTitle: {
		flexDirection: "row",
		justifyContent: "space-between",
		alignItems: "center",
		paddingHorizontal: space.l,
		paddingTop: space.xl,
		paddingBottom: space.s,
	},
	row: { minHeight: TAP + 12, flexDirection: "row", alignItems: "center", gap: space.m, paddingHorizontal: space.l, paddingVertical: space.m },
	rowIcon: { width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
	center: { flex: 1, alignItems: "center", justifyContent: "center", gap: space.m, padding: space.xl, minHeight: 320 },
	bigIcon: { width: 64, height: 64, borderRadius: 32, alignItems: "center", justifyContent: "center" },
	scrim: { flex: 1 },
	sheet: { borderTopLeftRadius: radius.l, borderTopRightRadius: radius.l, padding: space.xl, gap: space.m, borderWidth: StyleSheet.hairlineWidth },
	grabber: { width: 44, height: 5, borderRadius: 3, alignSelf: "center", marginBottom: space.s },
});
