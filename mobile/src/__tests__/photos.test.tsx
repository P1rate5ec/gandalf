// Photo bytes with the bearer header (never a token in a URL), job photo upload, and not_a_photo.
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ApiError, GandalfClient, sniffImage } from "../api/client";
import { REPLAY_KEY } from "../api/field";
import { MockGandalf } from "../api/mock";
import { MOCK_PHOTOS } from "../api/mockPhotos";
import type { PhotoUpload } from "../api/types";
import { bytesToBase64 } from "../lib/base64";
import { forgetPhotos } from "../lib/photoCache";
import { REFUSAL_WORDS } from "../lib/refusals";
import JobScreen from "../screens/JobScreen";
import StockItemScreen from "../screens/StockItemScreen";
import { renderScreen, setParams } from "./helpers";

jest.mock("expo-router", () => {
	const h = jest.requireActual("./helpers");
	return { useRouter: () => h.router, useLocalSearchParams: () => h.params, useFocusEffect: () => {} };
});

const U = (n: number) => `7c0f2a1e-5b3d-4e6f-8a9b-${String(n).padStart(12, "0")}`;
const PNG = Uint8Array.from(Buffer.from(MOCK_PHOTOS.tile!, "base64"));

beforeEach(() => {
	jest.clearAllMocks();
	setParams({});
	forgetPhotos();
});

type Seen = { url: string; init: RequestInit | undefined };

describe("photo bytes", () => {
	function client(res: () => Response, seen: Seen[] = []) {
		return new GandalfClient({
			baseUrl: "https://office.ts.net/m/v1",
			token: "secret-token",
			fetch: async (url, init) => {
				seen.push({ url, init });
				return res();
			},
		});
	}

	it("fetches with the bearer header, never the token in the URL, and returns a data URI", async () => {
		const seen: Seen[] = [];
		const c = client(() => new Response(PNG, { status: 200, headers: { "content-type": "image/png" } }), seen);
		const p = await c.photo("jobs", "j 1", "p1");
		expect(seen[0]!.url).toBe("https://office.ts.net/m/v1/jobs/j%201/photos/p1");
		expect(seen[0]!.url).not.toContain("secret-token");
		expect((seen[0]!.init!.headers as Record<string, string>).Authorization).toBe("Bearer secret-token");
		expect(seen[0]!.init!.redirect).toBe("error");
		expect(p.type).toBe("image/png");
		expect(p.uri).toBe(`data:image/png;base64,${Buffer.from(PNG).toString("base64")}`);
		expect(p.uri).not.toContain("secret-token");
		await c.photo("stock", "s1", "ph1");
		expect(seen[1]!.url).toBe("https://office.ts.net/m/v1/stock/s1/photos/ph1");
	});

	it("refuses bytes that aren't a JPEG, PNG or WebP", async () => {
		const c = client(() => new Response("<html>hi</html>", { status: 200, headers: { "content-type": "image/png" } }));
		await expect(c.photo("stock", "s1", "p1")).rejects.toMatchObject({ code: "not_a_photo" });
	});

	it("passes the computer's 422 not_a_photo and 404 on as their codes", async () => {
		const c = client(() => new Response(JSON.stringify({ error: "not_a_photo", message: "x" }), { status: 422 }));
		await expect(c.photo("stock", "s1", "p1")).rejects.toMatchObject({ code: "not_a_photo", status: 422 });
		const gone = client(() => new Response(JSON.stringify({ error: "not_found", message: "x" }), { status: 404 }));
		await expect(gone.photo("jobs", "j1", "p1")).rejects.toMatchObject({ code: "not_found" });
	});

	it("knows the three picture formats by their first bytes, and base64 matches Node's", () => {
		expect(sniffImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
		expect(sniffImage(PNG)).toBe("image/png");
		expect(sniffImage(Uint8Array.from(Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1")))).toBe("image/webp");
		expect(sniffImage(Uint8Array.from(Buffer.from("GIF89a", "latin1")))).toBeNull();
		for (const n of [0, 1, 2, 3, 4, 5, 255]) {
			const b = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 255);
			expect(bytesToBase64(b)).toBe(Buffer.from(b).toString("base64"));
		}
	});
});

describe("job photo upload", () => {
	const blob = new Blob([PNG], { type: "image/png" });
	const photo: PhotoUpload = { uri: "blob:x", name: "photo.jpg", type: "image/jpeg", size: PNG.length, blob };

	it("posts multipart photo, stage and caption", async () => {
		const seen: Seen[] = [];
		const c = new GandalfClient({
			baseUrl: "https://office.ts.net",
			token: "t",
			fetch: async (url, init) => {
				seen.push({ url, init });
				return new Response(JSON.stringify({ job_id: "j1", photo_id: "p9" }), { status: 200 });
			},
		});
		await c.addJobPhoto("j1", photo, "after", "  Tile done  ");
		expect(seen[0]!.url).toBe("https://office.ts.net/m/v1/jobs/j1/photos");
		const form = seen[0]!.init!.body as FormData;
		expect(form.getAll("photo")).toHaveLength(1);
		expect(form.get("stage")).toBe("after");
		expect(form.get("caption")).toBe("Tile done");
		await c.addJobPhoto("j1", photo, "during", "   ");
		expect((seen[1]!.init!.body as FormData).get("caption")).toBeNull();
	});

	it("shows the job's photos, loaded through the API, and adds one from the job screen", async () => {
		setParams({ id: "j_okafor" });
		const api = new MockGandalf({ delayMs: 0 });
		const load = jest.spyOn(api, "photo");
		const add = jest.spyOn(api, "addJobPhoto");
		await renderScreen(<JobScreen pick={async () => ({ ok: true, photo, preview: "blob:x" })} />, api);
		expect(await screen.findByTestId("job-photo-p1-image")).toBeTruthy();
		expect(load).toHaveBeenCalledWith("jobs", "j_okafor", "p1");
		await fireEvent.press(screen.getByTestId("photo-library"));
		await fireEvent.press(await screen.findByTestId("job-photo-stage-after"));
		await fireEvent.changeText(screen.getByTestId("job-photo-caption"), "Cabinets in");
		await fireEvent.press(screen.getByTestId("job-photo-send"));
		await waitFor(() => expect(add).toHaveBeenCalledWith("j_okafor", photo, "after", "Cabinets in", { key: expect.stringMatching(REPLAY_KEY) }));
		expect(await screen.findByTestId("job-notice")).toHaveTextContent("Photo added to the job.");
		expect(await screen.findByText("Cabinets in")).toBeTruthy();
	});

	it("says plainly when the computer refuses it as not a photo", async () => {
		setParams({ id: "j_okafor" });
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "addJobPhoto").mockRejectedValue(new ApiError("server", "not_a_photo", "x", 422));
		await renderScreen(<JobScreen pick={async () => ({ ok: true, photo, preview: "blob:x" })} />, api);
		await fireEvent.press(await screen.findByTestId("photo-library"));
		await fireEvent.press(await screen.findByTestId("job-photo-send"));
		expect(await screen.findByTestId("job-notice")).toHaveTextContent(REFUSAL_WORDS.not_a_photo!);
	});

	it("a stock photo the computer can't serve shows a plain placeholder", async () => {
		setParams({ id: U(1101) });
		const api = new MockGandalf({ delayMs: 0 });
		jest.spyOn(api, "photo").mockImplementation(async (_o, _i, id) => {
			if (id === "ph2") throw new ApiError("server", "not_a_photo", "x", 422);
			return { uri: "data:image/png;base64,AAAA", type: "image/png", bytes: 3 };
		});
		await renderScreen(<StockItemScreen />, api);
		expect(await screen.findByTestId("stock-photo-ph1-image")).toBeTruthy();
		expect(await screen.findByTestId("stock-photo-ph2-failed")).toHaveTextContent("Can't show this photo");
	});
});
