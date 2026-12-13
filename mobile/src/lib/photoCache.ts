// Recent photos from the computer, as data URIs, in memory only (never on disk). Cleared on unpair.

const CACHE_MAX = 24;
const cache = new Map<string, string>();

export function cachedPhoto(key: string): string | undefined {
	return cache.get(key);
}

export function rememberPhoto(key: string, uri: string) {
	cache.delete(key);
	cache.set(key, uri);
	while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
}

export function forgetPhotos() {
	cache.clear();
}
