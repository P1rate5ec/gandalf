import { Tabs } from "expo-router/js-tabs";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLive } from "../../session/LiveContext";
import { Icon, type IconName } from "../../ui/components";
import { useTheme } from "../../ui/theme";

function tabIcon(name: IconName, focusedName: IconName) {
	return ({ color, focused }: { color: unknown; focused: boolean }) => <Icon name={focused ? focusedName : name} size={26} color={typeof color === "string" ? color : undefined} />;
}

export default function TabsLayout() {
	const t = useTheme();
	const insets = useSafeAreaInsets();
	const { approvalsCount } = useLive();
	const badge = approvalsCount && approvalsCount > 0 ? approvalsCount : undefined;
	return (
		<Tabs
			screenOptions={{
				headerShown: false,
				tabBarActiveTintColor: t.primary,
				tabBarInactiveTintColor: t.muted,
				tabBarStyle: {
					backgroundColor: t.tabBar,
					borderTopColor: t.border,
					height: 64 + insets.bottom,
					paddingTop: 6,
				},
				tabBarLabelStyle: { fontSize: 12, fontWeight: "600" },
				tabBarBadgeStyle: { backgroundColor: t.accent, color: t.onAccent, fontWeight: "700" },
				sceneStyle: { backgroundColor: t.bg },
			}}
		>
			<Tabs.Screen name="index" options={{ title: "Today", tabBarIcon: tabIcon("sunny-outline", "sunny"), tabBarAccessibilityLabel: "Today" }} />
			<Tabs.Screen name="inbox" options={{ title: "Inbox", tabBarIcon: tabIcon("chatbubbles-outline", "chatbubbles"), tabBarAccessibilityLabel: "Inbox" }} />
			<Tabs.Screen
				name="approve"
				options={{
					title: "Approve",
					tabBarIcon: tabIcon("checkmark-circle-outline", "checkmark-circle"),
					tabBarBadge: badge,
					tabBarAccessibilityLabel: badge ? `Approve, ${badge} waiting` : "Approve",
				}}
			/>
			<Tabs.Screen name="ask" options={{ title: "Ask", tabBarIcon: tabIcon("sparkles-outline", "sparkles"), tabBarAccessibilityLabel: "Ask Gandalf" }} />
			<Tabs.Screen name="more" options={{ title: "More", tabBarIcon: tabIcon("grid-outline", "grid"), tabBarAccessibilityLabel: "More" }} />
		</Tabs>
	);
}
