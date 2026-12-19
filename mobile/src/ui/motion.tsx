import { type ReactNode, useEffect, useRef, useState } from "react";
import {
	AccessibilityInfo,
	Animated,
	Easing,
	type GestureResponderEvent,
	Platform,
	Pressable,
	type PressableProps,
	type PressableStateCallbackType,
	type StyleProp,
	View,
	type ViewStyle,
} from "react-native";

/*
 * Motion (D-171): small, springy feedback that makes the app feel alive without getting in the way.
 * Rules: only transform and opacity are animated, always on the native driver on a phone (the web
 * preview has no native driver), so frames stay on the UI thread at 60/120 fps; and with the phone's
 * Reduce Motion on, nothing moves: presses, entrances and the thinking dots render still.
 */

/** The native driver exists on iOS and Android; the web preview falls back to JavaScript. */
export const NATIVE_DRIVER = Platform.OS !== "web";
/** How far a pressed button, chip or card sinks. */
export const PRESS_SCALE = 0.96;

// One answer for the whole app, read once and kept current from the system's change event.
let reduceCached: boolean | null = null;
let reduceStarted = false;
const reduceListeners = new Set<(on: boolean) => void>();

function setReduce(on: unknown): void {
	reduceCached = on === true;
	for (const l of reduceListeners) l(reduceCached);
}

let reduceAsked: Promise<boolean> | null = null;

/**
 * Ask the phone once and follow its changes. Called at app start (`app/_layout.tsx`) so the answer is
 * known before the first screen animates anything.
 */
export function primeReduceMotion(): Promise<boolean> {
	if (reduceAsked) return reduceAsked;
	reduceStarted = true;
	try {
		AccessibilityInfo.addEventListener?.("reduceMotionChanged", setReduce);
		const asked = AccessibilityInfo.isReduceMotionEnabled?.();
		reduceAsked = Promise.resolve(asked)
			.then((on) => {
				setReduce(on);
				return reduceCached === true;
			})
			.catch(() => {
				// A platform that can't say moves as usual.
				setReduce(false);
				return false;
			});
	} catch {
		setReduce(false);
		reduceAsked = Promise.resolve(false);
	}
	return reduceAsked;
}

/**
 * True while the phone asks for reduced motion, and also while its answer is not known yet: nothing
 * moves until the phone has said motion is fine.
 */
export function useReduceMotion(): boolean {
	const [on, setOn] = useState(reduceCached ?? true);
	useEffect(() => {
		reduceListeners.add(setOn);
		if (!reduceStarted) void primeReduceMotion();
		if (reduceCached !== null) setOn(reduceCached);
		return () => {
			reduceListeners.delete(setOn);
		};
	}, []);
	return on;
}

/** For tests: forget the cached setting so the next hook reads it again. */
export function resetReduceMotionForTests(): void {
	reduceCached = null;
	reduceStarted = false;
	reduceAsked = null;
	reduceListeners.clear();
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type PressStyle = StyleProp<ViewStyle> | ((state: PressableStateCallbackType) => StyleProp<ViewStyle>);

/**
 * A Pressable that sinks a little on touch and springs back on release (a scale on the native driver).
 * The pressed colour change still happens through `style({ pressed })`, so it reads with Reduce Motion
 * on, where the scale stays at 1.
 */
export function PressableScale({
	style,
	onPressIn,
	onPressOut,
	scaleTo = PRESS_SCALE,
	...rest
}: Omit<PressableProps, "style"> & { style?: PressStyle; scaleTo?: number }) {
	const reduce = useReduceMotion();
	const scale = useRef(new Animated.Value(1)).current;
	const [pressed, setPressed] = useState(false);
	const springTo = (toValue: number, bounciness: number) => {
		if (reduce) {
			scale.setValue(1);
			return;
		}
		Animated.spring(scale, { toValue, speed: 40, bounciness, useNativeDriver: NATIVE_DRIVER }).start();
	};
	const resolved = typeof style === "function" ? style({ pressed }) : style;
	return (
		<AnimatedPressable
			{...rest}
			onPressIn={(e: GestureResponderEvent) => {
				setPressed(true);
				springTo(scaleTo, 0);
				onPressIn?.(e);
			}}
			onPressOut={(e: GestureResponderEvent) => {
				setPressed(false);
				springTo(1, 10);
				onPressOut?.(e);
			}}
			style={[resolved, { transform: [{ scale }] }]}
		/>
	);
}

/** Fades and springs its children up into place once, on mount (chat messages, the brief). */
export function Appear({
	children,
	delay = 0,
	from = 12,
	style,
	testID,
}: {
	children: ReactNode;
	delay?: number;
	from?: number;
	style?: StyleProp<ViewStyle>;
	testID?: string;
}) {
	const reduce = useReduceMotion();
	const opacity = useRef(new Animated.Value(reduce ? 1 : 0)).current;
	const y = useRef(new Animated.Value(reduce ? 0 : from)).current;
	useEffect(() => {
		if (reduce) {
			opacity.setValue(1);
			y.setValue(0);
			return;
		}
		const a = Animated.parallel([
			Animated.timing(opacity, { toValue: 1, duration: 200, delay, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE_DRIVER }),
			Animated.spring(y, { toValue: 0, delay, speed: 16, bounciness: 9, useNativeDriver: NATIVE_DRIVER }),
		]);
		a.start();
		return () => a.stop();
	}, [reduce, opacity, y, delay]);
	return (
		<Animated.View style={[style, { opacity, transform: [{ translateY: y }] }]} testID={testID}>
			{children}
		</Animated.View>
	);
}

/** Three soft dots that bob in turn while Gandalf thinks; still dots with Reduce Motion. */
export function TypingDots({ color, size = 6, testID = "typing-dots" }: { color: string; size?: number; testID?: string }) {
	const reduce = useReduceMotion();
	const a = useRef(new Animated.Value(0)).current;
	const b = useRef(new Animated.Value(0)).current;
	const c = useRef(new Animated.Value(0)).current;
	useEffect(() => {
		const dots = [a, b, c];
		if (reduce) {
			for (const d of dots) d.setValue(0.5);
			return;
		}
		const step = 150;
		const loops = dots.map((d, i) =>
			Animated.loop(
				Animated.sequence([
					Animated.delay(i * step),
					Animated.timing(d, { toValue: 1, duration: 300, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE_DRIVER }),
					Animated.timing(d, { toValue: 0, duration: 300, easing: Easing.in(Easing.quad), useNativeDriver: NATIVE_DRIVER }),
					Animated.delay((dots.length - 1 - i) * step + 200),
				]),
			),
		);
		for (const l of loops) l.start();
		return () => {
			for (const l of loops) l.stop();
		};
	}, [reduce, a, b, c]);
	return (
		<View
			style={{ flexDirection: "row", alignItems: "center", gap: size * 0.7, height: size * 3, width: size * 5 }}
			testID={testID}
			accessibilityElementsHidden
			importantForAccessibility="no-hide-descendants"
		>
			{[a, b, c].map((d, i) => (
				<Animated.View
					// biome-ignore lint/suspicious/noArrayIndexKey: three fixed dots
					key={i}
					style={{
						width: size,
						height: size,
						borderRadius: size / 2,
						backgroundColor: color,
						opacity: d.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }),
						transform: [{ translateY: d.interpolate({ inputRange: [0, 1], outputRange: [0, -size * 0.6] }) }],
					}}
				/>
			))}
		</View>
	);
}
