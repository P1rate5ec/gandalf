import { useRef } from "react";
import { Animated, PanResponder, Platform, RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import type { Approval, ApprovalAnswer } from "../api/types";
import { useResource } from "../hooks/useResource";
import { type BiometricResult, confirmWithBiometrics } from "../lib/biometric";
import { Card, EmptyView, ErrorView, Icon, LoadingView, Screen, ScreenHeader, Txt } from "../ui/components";
import { radius, space, useTheme } from "../ui/theme";
import { ApprovalBody, useApprovalDecider } from "./parts/ApprovalCard";

const SWIPE = 110;

function SwipeCard({ a, busy, onAnswer }: { a: Approval; busy: boolean; onAnswer: (answer: ApprovalAnswer) => void }) {
	const t = useTheme();
	const x = useRef(new Animated.Value(0)).current;
	const answerRef = useRef(onAnswer);
	answerRef.current = onAnswer;
	const pan = useRef(
		PanResponder.create({
			onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 14 && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
			onPanResponderMove: Animated.event([null, { dx: x }], { useNativeDriver: false }),
			onPanResponderRelease: (_e, g) => {
				const answer: ApprovalAnswer | null = g.dx > SWIPE ? "approve" : g.dx < -SWIPE ? "decline" : null;
				Animated.spring(x, { toValue: 0, useNativeDriver: Platform.OS !== "web" }).start();
				if (answer) answerRef.current(answer);
			},
			onPanResponderTerminate: () => Animated.spring(x, { toValue: 0, useNativeDriver: Platform.OS !== "web" }).start(),
		}),
	).current;
	const rotate = x.interpolate({ inputRange: [-300, 0, 300], outputRange: ["-4deg", "0deg", "4deg"] });
	const approveOpacity = x.interpolate({ inputRange: [0, SWIPE], outputRange: [0, 1], extrapolate: "clamp" });
	const declineOpacity = x.interpolate({ inputRange: [-SWIPE, 0], outputRange: [1, 0], extrapolate: "clamp" });

	return (
		<View testID={`approval-${a.id}`}>
			<View style={[StyleSheet.absoluteFill, styles.under]} pointerEvents="none">
				<Animated.View style={[styles.hint, { backgroundColor: t.goodSoft, opacity: approveOpacity }]}>
					<Icon name="checkmark" size={28} color={t.good} />
					<Txt variant="heading" color={t.good}>
						Approve
					</Txt>
				</Animated.View>
				<Animated.View style={[styles.hint, styles.hintRight, { backgroundColor: t.dangerSoft, opacity: declineOpacity }]}>
					<Txt variant="heading" color={t.danger}>
						Decline
					</Txt>
					<Icon name="close" size={28} color={t.danger} />
				</Animated.View>
			</View>
			<Animated.View
				{...pan.panHandlers}
				style={{ transform: [{ translateX: x }, { rotate }] }}
				accessibilityActions={[
					{ name: "approve", label: "Approve" },
					{ name: "decline", label: "Decline" },
				]}
				onAccessibilityAction={(e) => onAnswer(e.nativeEvent.actionName === "approve" ? "approve" : "decline")}
			>
				<Card style={{ gap: space.m }}>
					<ApprovalBody a={a} busy={busy} onAnswer={onAnswer} />
					<Txt variant="small" muted style={{ textAlign: "center" }}>
						Swipe right to approve, left to decline
					</Txt>
				</Card>
			</Animated.View>
		</View>
	);
}

type Props = { confirm?: (prompt: string) => Promise<BiometricResult> };

export default function ApproveScreen({ confirm = confirmWithBiometrics }: Props) {
	const t = useTheme();
	const r = useResource(async (x) => x.approvals());
	const d = useApprovalDecider({
		confirm,
		onGone: (id) => r.setData((prev) => (prev ? { ...prev, approvals: prev.approvals.filter((x) => x.id !== id) } : prev)),
		onStale: () => void r.refresh(),
	});
	const notice = d.notice;

	const list = r.data?.approvals ?? [];
	const unreadable = r.data?.unreadable ?? [];
	return (
		<Screen>
			<ScreenHeader title="Approvals" back subtitle={list.length > 0 ? `${list.length} waiting for your OK` : undefined} />
			{notice ? (
				<View
					accessibilityRole="alert"
					accessibilityLiveRegion="polite"
					style={[styles.notice, { backgroundColor: notice.tone === "good" ? t.goodSoft : notice.tone === "danger" ? t.dangerSoft : t.cardAlt }]}
					testID="approve-notice"
				>
					<Txt color={notice.tone === "good" ? t.good : notice.tone === "danger" ? t.danger : t.text}>{notice.text}</Txt>
				</View>
			) : null}
			{r.loading ? (
				<LoadingView />
			) : !r.data ? (
				<ErrorView error={r.error} onRetry={r.reload} />
			) : (
				<ScrollView
					contentContainerStyle={{ padding: space.l, gap: space.l, paddingBottom: space.xxl, flexGrow: 1 }}
					refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
				>
					{unreadable.length > 0 ? (
						<Card tone="danger">
							<Txt testID="approvals-unreadable">{`Couldn't read ${unreadable.join(", ")} on the computer, so this list may be missing some. Check on the computer.`}</Txt>
						</Card>
					) : null}
					{list.length === 0 && unreadable.length === 0 ? (
						<EmptyView title="All clear" detail="Nothing is waiting for your OK. Gandalf asks here before anything goes out." />
					) : (
						list.map((a) => <SwipeCard key={a.id} a={a} busy={d.busy === a.id} onAnswer={(ans) => void d.run(a, ans)} />)
					)}
				</ScrollView>
			)}
			{d.practiceSheet}
		</Screen>
	);
}

const styles = StyleSheet.create({
	under: { flexDirection: "row", borderRadius: radius.m, overflow: "hidden" },
	hint: {
		position: "absolute",
		top: 0,
		bottom: 0,
		left: 0,
		right: 0,
		flexDirection: "row",
		alignItems: "center",
		gap: space.s,
		paddingHorizontal: space.xl,
		borderRadius: radius.m,
	},
	hintRight: { justifyContent: "flex-end" },
	notice: { marginHorizontal: space.l, padding: space.m, borderRadius: radius.s },
});
