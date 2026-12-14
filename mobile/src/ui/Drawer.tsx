import { useRouter } from "expo-router";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { drawerSections } from "../lib/drawerMenu";
import { haptic } from "../lib/haptics";
import { speaksCore } from "../lib/moreMenu";
import { useChats } from "../session/ChatContext";
import { useLive } from "../session/LiveContext";
import { useSession } from "../session/SessionContext";
import { Card, Icon, SimulationBanner, Txt } from "./components";
import { radius, space, useTheme } from "./theme";

/*
 * The side drawer (D-170) that replaced the five-tab bar: New chat, this session's chats, then every
 * place, driven by `moreMenu.ts` through `drawerMenu.ts`. Opened by the menu button on Home or a swipe
 * from the left edge; closed by a tap outside, a swipe left, or the Close button.
 */

type DrawerCtl = { open: () => void; close: () => void; visible: boolean };
const Ctx = createContext<DrawerCtl>({ open: () => {}, close: () => {}, visible: false });

export function useDrawer(): DrawerCtl {
	return useContext(Ctx);
}

export function DrawerProvider({ children }: { children: ReactNode }) {
	const [visible, setVisible] = useState(false);
	const open = useCallback(() => {
		haptic("select");
		setVisible(true);
	}, []);
	const close = useCallback(() => setVisible(false), []);
	const value = useMemo(() => ({ open, close, visible }), [open, close, visible]);
	const router = useRouter();
	return (
		<Ctx.Provider value={value}>
			{children}
			<DrawerPanel visible={visible} onClose={close} onNavigate={(href) => router.push(href as never)} />
		</Ctx.Provider>
	);
}

/** A thin strip on the left edge: swipe right to open the drawer. */
export function EdgeSwipe() {
	const { open } = useDrawer();
	const pan = useRef(
		PanResponder.create({
			onMoveShouldSetPanResponder: (_e, g) => g.dx > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
			onPanResponderRelease: (_e, g) => {
				if (g.dx > 40) open();
			},
		}),
	).current;
	return <View {...pan.panHandlers} style={styles.edge} importantForAccessibility="no" accessibilityElementsHidden testID="drawer-edge" />;
}

export function DrawerPanel({ visible, onClose, onNavigate }: { visible: boolean; onClose: () => void; onNavigate: (href: string) => void }) {
	const t = useTheme();
	const insets = useSafeAreaInsets();
	const { width } = useWindowDimensions();
	const panelWidth = Math.min(330, Math.round(width * 0.84));
	const { versions, me } = useSession();
	const { approvalsCount } = useLive();
	const chats = useChats();
	const x = useRef(new Animated.Value(-panelWidth)).current;
	const [shown, setShown] = useState(visible);
	const reduceMotion = useRef(false);

	useEffect(() => {
		AccessibilityInfo.isReduceMotionEnabled?.()
			.then((on) => {
				reduceMotion.current = on;
			})
			.catch(() => undefined);
	}, []);

	useEffect(() => {
		const native = Platform.OS !== "web";
		if (visible) {
			setShown(true);
			if (reduceMotion.current) x.setValue(0);
			else Animated.timing(x, { toValue: 0, duration: 220, useNativeDriver: native }).start();
		} else if (shown) {
			if (reduceMotion.current) {
				x.setValue(-panelWidth);
				setShown(false);
			} else Animated.timing(x, { toValue: -panelWidth, duration: 180, useNativeDriver: native }).start(() => setShown(false));
		}
	}, [visible, shown, x, panelWidth]);

	const pan = useRef(
		PanResponder.create({
			onMoveShouldSetPanResponder: (_e, g) => g.dx < -12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
			onPanResponderRelease: (_e, g) => {
				if (g.dx < -50) onClose();
			},
		}),
	).current;

	const go = (href: string) => {
		haptic("select");
		onClose();
		onNavigate(href);
	};
	const sections = drawerSections(versions);
	const badge = approvalsCount && approvalsCount > 0 ? approvalsCount : 0;

	return (
		<Modal visible={shown} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
			<View style={{ flex: 1, flexDirection: "row" }}>
				<Animated.View
					{...pan.panHandlers}
					accessibilityViewIsModal
					style={[styles.panel, { width: panelWidth, backgroundColor: t.bg, borderRightColor: t.separator, paddingTop: insets.top + space.s, transform: [{ translateX: x }] }]}
					testID="drawer"
				>
					<View style={styles.top}>
						<View style={{ flex: 1 }}>
							<Txt variant="title" accessibilityRole="header">
								Gandalf
							</Txt>
							{me?.business.name ? (
								<Txt variant="small" muted numberOfLines={1}>
									{me.business.name}
								</Txt>
							) : null}
						</View>
						<Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close menu" hitSlop={8} style={styles.close} testID="drawer-close">
							<Icon name="close" size={22} color={t.muted} />
						</Pressable>
					</View>
					<ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + space.xl }}>
						<Pressable
							onPress={() => {
								haptic("select");
								chats.newChat();
								onClose();
							}}
							accessibilityRole="button"
							accessibilityLabel="New chat"
							testID="drawer-new-chat"
							style={({ pressed }) => [styles.newChat, { backgroundColor: pressed ? t.cardAlt : t.card }]}
						>
							<Icon name="create-outline" size={20} color={t.text} />
							<Txt variant="heading">New chat</Txt>
						</Pressable>

						<Txt variant="tiny" muted style={styles.label} accessibilityRole="header">
							RECENT
						</Txt>
						{chats.chats.length === 0 ? (
							<Txt variant="small" muted style={styles.none} testID="drawer-no-chats">
								Your chats from this session show here.
							</Txt>
						) : (
							chats.chats.map((c) => (
								<Pressable
									key={c.id}
									onPress={() => {
										haptic("select");
										chats.openChat(c.id);
										onClose();
									}}
									accessibilityRole="button"
									accessibilityLabel={`Open chat: ${c.title}`}
									accessibilityState={{ selected: chats.activeId === c.id }}
									testID={`drawer-chat-${c.id}`}
									style={({ pressed }) => [styles.item, { backgroundColor: pressed || chats.activeId === c.id ? t.card : "transparent" }]}
								>
									<Txt numberOfLines={1} style={{ flex: 1 }}>
										{c.title}
									</Txt>
								</Pressable>
							))
						)}

						{!speaksCore(versions) ? (
							<Card tone="danger" style={{ marginHorizontal: space.m, marginTop: space.m }}>
								<Txt testID="drawer-versions">{`Your computer serves phone version ${versions!.join(", ")}, which this app doesn't speak. Update the app or the computer.`}</Txt>
							</Card>
						) : null}

						{sections.map((s, i) => (
							<View key={s.title ?? `s${i}`} style={{ marginTop: space.l }}>
								{s.title ? (
									<Txt variant="tiny" muted style={styles.label} accessibilityRole="header">
										{s.title.toUpperCase()}
									</Txt>
								) : (
									<View style={[styles.rule, { backgroundColor: t.separator }]} />
								)}
								{s.places.map((p) => {
									const n = p.badge === "approvals" ? badge : 0;
									return (
										<Pressable
											key={p.key}
											onPress={() => go(p.href)}
											accessibilityRole="button"
											accessibilityLabel={n > 0 ? `${p.title}, ${n} waiting` : p.title}
											testID={`drawer-${p.key}`}
											style={({ pressed }) => [styles.item, { backgroundColor: pressed ? t.card : "transparent" }]}
										>
											<Icon name={p.icon} size={21} color={t.muted} />
											<Txt style={{ flex: 1 }}>{p.title}</Txt>
											{n > 0 ? (
												<View style={[styles.badge, { backgroundColor: t.accent }]} testID="drawer-approvals-badge">
													<Txt variant="tiny" color={t.onAccent}>
														{String(n)}
													</Txt>
												</View>
											) : null}
										</Pressable>
									);
								})}
							</View>
						))}
						<View style={{ marginTop: space.l }}>
							<SimulationBanner />
						</View>
					</ScrollView>
				</Animated.View>
				<Pressable style={[styles.scrim, { backgroundColor: t.scrim }]} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close menu" />
			</View>
		</Modal>
	);
}

const styles = StyleSheet.create({
	edge: { position: "absolute", left: 0, top: 0, bottom: 0, width: 18, zIndex: 5 },
	panel: { height: "100%", borderRightWidth: StyleSheet.hairlineWidth },
	scrim: { flex: 1 },
	top: { flexDirection: "row", alignItems: "center", paddingHorizontal: space.l, paddingBottom: space.m, gap: space.s },
	close: { width: 40, height: 40, borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
	newChat: { flexDirection: "row", alignItems: "center", gap: space.m, marginHorizontal: space.m, paddingHorizontal: space.l, minHeight: 50, borderRadius: radius.m },
	label: { paddingHorizontal: space.xl, paddingTop: space.l, paddingBottom: space.xs, letterSpacing: 0.6 },
	none: { paddingHorizontal: space.xl, paddingVertical: space.s },
	item: { flexDirection: "row", alignItems: "center", gap: space.m, marginHorizontal: space.m, paddingHorizontal: space.m, minHeight: 46, borderRadius: radius.s },
	rule: { height: StyleSheet.hairlineWidth, marginHorizontal: space.xl, marginBottom: space.s },
	badge: { minWidth: 24, height: 22, borderRadius: 11, paddingHorizontal: 7, alignItems: "center", justifyContent: "center" },
});
