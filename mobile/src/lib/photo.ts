import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";
import { MAX_PHOTO_BYTES } from "../api/client";
import type { PhotoUpload } from "../api/types";

/** The longest side sent to the computer; plenty for a listing, far under 8 MB as JPEG. */
export const MAX_EDGE = 2048;

export type PickResult = { ok: true; photo: PhotoUpload; preview: string } | { ok: false; cancelled: boolean; message: string };

/** Width and height that fit inside `max` on the longest side, or null when it already fits. */
export function fitWithin(width: number, height: number, max = MAX_EDGE): { width: number } | { height: number } | null {
	if (width <= max && height <= max) return null;
	return width >= height ? { width: max } : { height: max };
}

async function sizeOf(uri: string): Promise<{ size: number | null; blob?: Blob }> {
	try {
		const blob = await (await fetch(uri)).blob();
		return Platform.OS === "web" ? { size: blob.size, blob } : { size: blob.size };
	} catch {
		return { size: null };
	}
}

/**
 * Makes a photo ready to send: smaller (longest side `edge`) and re-encoded as JPEG on the phone.
 * Re-encoding writes only the pixels, so the camera's metadata (such as where it was taken) is
 * not carried over (the computer does not strip it yet, FL-42).
 */
export async function preparePhoto(asset: { uri: string; width: number; height: number }, edge = MAX_EDGE, compress = 0.8): Promise<PhotoUpload> {
	const ctx = ImageManipulator.manipulate(asset.uri);
	const fit = fitWithin(asset.width, asset.height, edge);
	if (fit) ctx.resize(fit);
	const image = await ctx.renderAsync();
	const saved = await image.saveAsync({ compress, format: SaveFormat.JPEG });
	const { size, blob } = await sizeOf(saved.uri);
	return { uri: saved.uri, name: `photo-${Date.now()}.jpg`, type: "image/jpeg", size, ...(blob ? { blob } : {}) };
}

/** Takes a photo with the camera, or picks one from the library, and prepares it. */
export async function pickPhoto(source: "camera" | "library"): Promise<PickResult> {
	try {
		if (source === "camera") {
			const p = await ImagePicker.requestCameraPermissionsAsync();
			if (!p.granted) return { ok: false, cancelled: false, message: "Gandalf needs the camera to photograph stock. Allow it in the phone's Settings." };
		}
		const options: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 1, exif: false, allowsEditing: false };
		const r = source === "camera" ? await ImagePicker.launchCameraAsync(options) : await ImagePicker.launchImageLibraryAsync(options);
		if (r.canceled || !r.assets?.[0]) return { ok: false, cancelled: true, message: "No photo chosen." };
		const asset = r.assets[0];
		let photo = await preparePhoto(asset);
		if (photo.size !== null && photo.size > MAX_PHOTO_BYTES) photo = await preparePhoto(asset, 1600, 0.6);
		if (photo.size !== null && photo.size > MAX_PHOTO_BYTES) {
			return { ok: false, cancelled: false, message: "That photo is over 8 MB even after making it smaller. Try another." };
		}
		return { ok: true, photo, preview: photo.uri };
	} catch {
		return { ok: false, cancelled: false, message: "The phone couldn't get that photo ready. Try again." };
	}
}
