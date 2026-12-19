import { useRouter } from "expo-router";
import { ScrollView, View } from "react-native";
import { groupsFor, speaksCore } from "../lib/moreMenu";
import { useSession } from "../session/SessionContext";
import { Card, Row, RowCard, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { space } from "../ui/theme";

export default function MoreScreen() {
	const router = useRouter();
	const { me, versions } = useSession();
	return (
		<Screen>
			<ScreenHeader title="More" back subtitle={me?.business.name ?? undefined} />
			<ScrollView contentContainerStyle={{ paddingBottom: space.xxl }}>
				{!speaksCore(versions) ? (
					<View style={{ paddingHorizontal: space.l, paddingTop: space.l }}>
						<Card tone="danger">
							<Txt testID="more-versions">{`Your computer serves phone version ${versions!.join(", ")}, which this app doesn't speak. Update the app or the computer.`}</Txt>
						</Card>
					</View>
				) : null}
				{groupsFor(versions).map((g) => (
					<View key={g.title}>
						<SectionTitle>{g.title}</SectionTitle>
						<RowCard>
							{g.places.map((p, i) => (
								<Row
									divider={i > 0}
									key={p.key}
									icon={p.icon}
									title={p.title}
									detail={p.detail}
									onPress={() => router.push(p.href as never)}
									testID={`more-${p.key}`}
								/>
							))}
						</RowCard>
					</View>
				))}
			</ScrollView>
		</Screen>
	);
}
