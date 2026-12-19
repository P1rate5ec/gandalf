import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import type { PhotoUpload } from "../api/types";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatDay, formatMoney, orNotSet, plainWord, redactCards } from "../lib/format";
import { type PickResult, pickPhoto } from "../lib/photo";
import { refusalWords } from "../lib/refusals";
import { useSession } from "../session/SessionContext";
import { AuthPhoto } from "../ui/AuthPhoto";
import { Card, Fact, Loaded, Notice, Pill, Row, RowCard, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { radius, space, useTheme } from "../ui/theme";
import { stageTone } from "./JobsScreen";
import { PhotoButtons } from "./parts/PhotoPicker";

export default function StockItemScreen({ pick = pickPhoto }: { pick?: (source: "camera" | "library") => Promise<PickResult> }) {
	const { id } = useLocalSearchParams<{ id: string }>();
	const itemId = String(id ?? "");
	const t = useTheme();
	const tz = useBusinessTz();
	const { api } = useSession();
	const r = useResource((x) => x.stockItem(itemId), itemId);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{ text: string; tone: "good" | "danger" } | null>(null);

	const add = async (source: "camera" | "library") => {
		setNotice(null);
		const got = await pick(source);
		if (!got.ok) {
			if (!got.cancelled) setNotice({ text: got.message, tone: "danger" });
			return;
		}
		await upload(got.photo);
	};
	const upload = async (photo: PhotoUpload) => {
		setBusy(true);
		try {
			await api.addStockPhoto(itemId, photo);
			setNotice({ text: "Photo added.", tone: "good" });
			void r.refresh();
		} catch (e) {
			setNotice({ text: refusalWords(e), tone: "danger" });
		} finally {
			setBusy(false);
		}
	};

	return (
		<Screen>
			<ScreenHeader title={r.data?.title ?? "Item"} back />
			{notice ? <Notice text={notice.text} tone={notice.tone} testID="stock-notice" /> : null}
			<Loaded r={r}>
				{(s) => (
					<ScrollView
						contentContainerStyle={{ paddingBottom: space.xxl }}
						refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.muted} />}
					>
						<View style={{ paddingHorizontal: space.l, gap: space.s }}>
							<Card>
								<View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
									<Pill label={plainWord(s.state)} tone={stageTone(s.state)} />
									<Txt variant="title">{s.asking ? formatMoney(s.asking) : "No price yet"}</Txt>
								</View>
								{s.state === "proposed" ? <Txt muted>A proposal: it reaches the catalogue when you confirm its facts on the computer.</Txt> : null}
								<Fact label="On hand" value={String(s.quantity.on_hand)} />
								<Fact label="Held for buyers" value={String(s.quantity.held)} />
								<Fact label="Sold" value={String(s.quantity.sold)} />
								{s.quantity.returned > 0 ? <Fact label="Returned" value={String(s.quantity.returned)} /> : null}
								<Fact label="Cost" value={formatMoney(s.unit_cost, undefined, "Not known")} />
							</Card>
						</View>
						<SectionTitle>Details</SectionTitle>
						<RowCard>
							<Row title={orNotSet(s.category)} detail="Category" />
							<Row divider title={orNotSet(s.condition)} detail="Condition" />
							<Row divider title={orNotSet(s.measurements)} detail="Size" />
							<Row divider title={orNotSet(s.location)} detail="Where it is" />
							<Row divider title={s.owner_words ? redactCards(s.owner_words) : "Not set yet"} detail="Your words" />
						</RowCard>
						<SectionTitle>{`Photos (${s.photos.length})`}</SectionTitle>
						<View style={{ paddingHorizontal: space.l, gap: space.m }}>
							{s.photos.length > 0 ? (
								<View style={styles.photos}>
									{s.photos.map((p) => (
										<View key={p.id} style={styles.photo}>
											<AuthPhoto
												owner="stock"
												ownerId={s.id}
												photoId={p.id}
												label={`Photo from ${formatDay(p.at, tz)}`}
												style={styles.picture}
												testID={`stock-photo-${p.id}`}
											/>
											<Txt variant="tiny" muted>
												{formatDay(p.at, tz)}
											</Txt>
										</View>
									))}
								</View>
							) : null}
							<PhotoButtons onPick={(src) => void add(src)} busy={busy} />
						</View>
						<SectionTitle>History</SectionTitle>
						<RowCard>
							{s.movements.length === 0 ? (
								<Txt muted style={{ padding: space.l }}>
									Nothing yet.
								</Txt>
							) : (
								s.movements.map((m, i) => <Row key={`${m.at}_${i}`} divider={i > 0} title={plainWord(m.kind)} detail={formatDay(m.at, tz)} />)
							)}
						</RowCard>
					</ScrollView>
				)}
			</Loaded>
		</Screen>
	);
}

const styles = StyleSheet.create({
	photos: { flexDirection: "row", flexWrap: "wrap", gap: space.s },
	photo: { width: "31.5%", gap: 2 },
	picture: { width: "100%", aspectRatio: 1, borderRadius: radius.s },
});
