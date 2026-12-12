import { useRouter } from "expo-router";
import { ScrollView, View } from "react-native";
import { placesFor } from "../lib/moreMenu";
import { useSession } from "../session/SessionContext";
import { Card, Row, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { space } from "../ui/theme";

export default function MoreScreen() {
	const router = useRouter();
	const { me } = useSession();
	return (
		<Screen>
			<ScreenHeader title="More" subtitle={me?.business.name ?? undefined} />
			<ScrollView contentContainerStyle={{ paddingBottom: space.xxl }}>
				<View style={{ paddingHorizontal: space.l }}>
					<Card style={{ padding: 0, gap: 0, overflow: "hidden" }}>
						{placesFor().map((p, i) => (
							<Row divider={i > 0} key={p.key} icon={p.icon} title={p.title} detail={p.detail} onPress={() => router.push(p.href as never)} testID={`more-${p.key}`} />
						))}
					</Card>
				</View>
				<SectionTitle>Coming next</SectionTitle>
				<View style={{ paddingHorizontal: space.l }}>
					<Txt variant="small" muted>
						Calls, contacts, leads, tasks, sending estimates and invoices, and adding stock with the camera arrive when your computer is updated.
					</Txt>
				</View>
			</ScrollView>
		</Screen>
	);
}
