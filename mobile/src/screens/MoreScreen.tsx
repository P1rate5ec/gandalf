import { useRouter } from "expo-router";
import { ScrollView, View } from "react-native";
import { groupsFor } from "../lib/moreMenu";
import { useSession } from "../session/SessionContext";
import { Row, RowCard, Screen, ScreenHeader, SectionTitle } from "../ui/components";
import { space } from "../ui/theme";

export default function MoreScreen() {
	const router = useRouter();
	const { me } = useSession();
	return (
		<Screen>
			<ScreenHeader title="More" subtitle={me?.business.name ?? undefined} />
			<ScrollView contentContainerStyle={{ paddingBottom: space.xxl }}>
				{groupsFor().map((g) => (
					<View key={g.title}>
						<SectionTitle>{g.title}</SectionTitle>
						<RowCard>
							{g.places.map((p, i) => (
								<Row divider={i > 0} key={p.key} icon={p.icon} title={p.title} detail={p.detail} onPress={() => router.push(p.href as never)} testID={`more-${p.key}`} />
							))}
						</RowCard>
					</View>
				))}
			</ScrollView>
		</Screen>
	);
}
