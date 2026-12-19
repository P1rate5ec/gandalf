import { useRouter } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { formatWhen } from "../lib/format";
import { Icon, Txt } from "../ui/components";
import { radius, space, TAP, useTheme } from "../ui/theme";
import { useField } from "./FieldContext";
import { cachedAt } from "./offlineApi";

// What the owner sees of the field mode (lane field, D-168): a plain line when a screen shows what
// the phone kept instead of a live answer, and a bar when changes wait to be sent.

/** "Offline, last updated …" when `data` came from the phone's cache; nothing for a live answer. */
export function OfflineNote({ data, testID = "offline-note" }: { data: unknown; testID?: string }) {
	const t = useTheme();
	const tz = useBusinessTz();
	const at = cachedAt(data);
	if (at === undefined) return null;
	const words = `Offline, last updated ${formatWhen(at, tz)}`;
	return (
		<View
			accessibilityRole="alert"
			accessibilityLabel={`${words}. What you see may be out of date.`}
			style={[s.note, { backgroundColor: t.cardAlt, borderColor: t.border }]}
			testID={testID}
		>
			<Icon name="cloud-offline-outline" size={18} color={t.muted} />
			<View style={{ flex: 1 }}>
				<Txt variant="small" style={{ fontWeight: "600" }}>
					{words}
				</Txt>
				<Txt variant="tiny" muted>
					Can't reach your computer. This is what the phone kept; notes, photos and other safe changes are saved and sent later.
				</Txt>
			</View>
		</View>
	);
}

/** How many changes wait, or need the owner; opens the list. Nothing when the queue is empty. */
export function QueueBar({ testID = "queue-bar" }: { testID?: string }) {
	const t = useTheme();
	const router = useRouter();
	const { items, net } = useField();
	if (items.length === 0) return null;
	const stopped = items.filter((i) => i.state === "stopped").length;
	const n = items.length;
	const words =
		stopped > 0
			? `${stopped === 1 ? "A change needs" : `${stopped} changes need`} you before the rest can be sent`
			: `${n === 1 ? "1 change waits" : `${n} changes wait`} to be sent${net.reachable === false ? " when your computer answers" : ""}`;
	return (
		<Pressable
			onPress={() => router.push("/queue" as never)}
			accessibilityRole="button"
			accessibilityLabel={words}
			accessibilityHint="Opens the list of changes saved on this phone"
			style={[s.bar, { backgroundColor: stopped > 0 ? t.dangerSoft : t.accentSoft }]}
			testID={testID}
		>
			<Icon name={stopped > 0 ? "alert-circle-outline" : "time-outline"} size={20} color={stopped > 0 ? t.danger : t.text} />
			<Txt style={{ flex: 1 }} color={stopped > 0 ? t.danger : t.text}>
				{words}
			</Txt>
			<Icon name="chevron-forward" size={18} color={t.muted} />
		</Pressable>
	);
}

const s = StyleSheet.create({
	note: {
		flexDirection: "row",
		gap: space.s,
		alignItems: "flex-start",
		marginHorizontal: space.l,
		marginBottom: space.s,
		padding: space.m,
		borderRadius: radius.s,
		borderWidth: 1,
	},
	bar: {
		flexDirection: "row",
		gap: space.s,
		alignItems: "center",
		marginHorizontal: space.l,
		marginBottom: space.s,
		paddingHorizontal: space.m,
		minHeight: TAP,
		borderRadius: radius.s,
	},
});
