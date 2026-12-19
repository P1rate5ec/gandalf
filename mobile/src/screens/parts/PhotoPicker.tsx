import { Image, Platform, View } from "react-native";
import { Button, Txt } from "../../ui/components";
import { radius, space, useTheme } from "../../ui/theme";

/** Two big buttons: take a photo, or pick one; and the chosen photo's preview. */
export function PhotoButtons({ onPick, busy, preview }: { onPick: (source: "camera" | "library") => void; busy?: boolean; preview?: string | null }) {
	const t = useTheme();
	return (
		<View style={{ gap: space.s }}>
			{preview ? (
				<Image
					source={{ uri: preview }}
					style={{ width: "100%", aspectRatio: 4 / 3, borderRadius: radius.m, backgroundColor: t.cardAlt }}
					resizeMode="cover"
					accessibilityLabel="The photo you chose"
					testID="photo-preview"
				/>
			) : null}
			<View style={{ flexDirection: "row", gap: space.s }}>
				<Button
					label={Platform.OS === "web" ? "Camera" : "Take a photo"}
					icon="camera"
					onPress={() => onPick("camera")}
					busy={busy}
					style={{ flex: 1 }}
					testID="photo-camera"
				/>
				<Button
					label="From photos"
					kind="secondary"
					icon="images-outline"
					onPress={() => onPick("library")}
					disabled={busy}
					style={{ flex: 1 }}
					testID="photo-library"
				/>
			</View>
			<Txt variant="small" muted>
				The phone makes the photo smaller (under 8 MB) and re-saves it without where it was taken; the computer strips what is left before keeping it.
			</Txt>
		</View>
	);
}
