import { useEffect, useState } from "react";
import { ActivityIndicator, Image, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { isApiError } from "../api/client";
import type { PhotoOwner } from "../api/types";
import { cachedPhoto, rememberPhoto } from "../lib/photoCache";
import { useApi } from "../session/SessionContext";
import { Icon, Txt } from "./components";
import { useTheme } from "./theme";

// A photo from the computer. Its bytes need the bearer header like every route, so they are fetched
// by the client and shown as a `data:` URI: the token is never put in a URL, and an image component
// is never given the computer's address. Kept in memory only (`lib/photoCache.ts`), never on disk.

type State = { kind: "loading" } | { kind: "shown"; uri: string } | { kind: "failed"; words: string };

export function AuthPhoto({
	owner,
	ownerId,
	photoId,
	label,
	style,
	testID,
}: {
	owner: PhotoOwner;
	ownerId: string;
	photoId: string;
	label: string;
	style?: StyleProp<ViewStyle>;
	testID?: string;
}) {
	const api = useApi();
	const t = useTheme();
	const key = `${owner}/${ownerId}/${photoId}`;
	const [state, setState] = useState<State>(() => {
		const hit = cachedPhoto(key);
		return hit ? { kind: "shown", uri: hit } : { kind: "loading" };
	});

	useEffect(() => {
		const hit = cachedPhoto(key);
		if (hit) {
			setState({ kind: "shown", uri: hit });
			return;
		}
		let alive = true;
		setState({ kind: "loading" });
		api
			.photo(owner, ownerId, photoId)
			.then((p) => {
				rememberPhoto(key, p.uri);
				if (alive) setState({ kind: "shown", uri: p.uri });
			})
			.catch((e: unknown) => {
				if (!alive) return;
				const words =
					isApiError(e) && e.code === "not_a_photo" ? "Can't show this photo" : isApiError(e) && e.code === "not_found" ? "Photo removed" : "Couldn't load";
				setState({ kind: "failed", words });
			});
		return () => {
			alive = false;
		};
	}, [api, key, owner, ownerId, photoId]);

	return (
		<View
			style={[styles.box, { backgroundColor: t.cardAlt, borderColor: t.border }, style]}
			accessible
			accessibilityRole="image"
			accessibilityLabel={label}
			testID={testID}
		>
			{state.kind === "shown" ? (
				<Image source={{ uri: state.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" testID={testID ? `${testID}-image` : undefined} />
			) : state.kind === "loading" ? (
				<ActivityIndicator color={t.muted} />
			) : (
				<View style={{ alignItems: "center", gap: 4, padding: 4 }}>
					<Icon name="image-outline" size={26} color={t.muted} />
					<Txt variant="tiny" muted style={{ textAlign: "center" }} testID={testID ? `${testID}-failed` : undefined}>
						{state.words}
					</Txt>
				</View>
			)}
		</View>
	);
}

const styles = StyleSheet.create({
	box: { overflow: "hidden", alignItems: "center", justifyContent: "center", borderWidth: StyleSheet.hairlineWidth },
});
