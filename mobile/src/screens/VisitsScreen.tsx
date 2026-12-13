import { SectionList, RefreshControl } from "react-native";
import { useBusinessTz } from "../hooks/useBusinessTz";
import { useResource } from "../hooks/useResource";
import { formatTime, formatWhen, plainWord } from "../lib/format";
import { EmptyView, Loaded, Pill, Row, Screen, ScreenHeader, SectionTitle } from "../ui/components";
import { useTheme } from "../ui/theme";
import { statusTone } from "./LeadsScreen";

export default function VisitsScreen() {
	const t = useTheme();
	const tz = useBusinessTz();
	const r = useResource((api) => api.appointments());
	return (
		<Screen>
			<ScreenHeader title="Visits" back subtitle="Booked visits, soonest first" />
			<Loaded r={r}>
				{(d) => {
					const now = new Date().toISOString();
					const coming = d.appointments.filter((a) => a.ends_at >= now);
					const past = d.appointments.filter((a) => a.ends_at < now);
					const sections = [
						...(coming.length ? [{ title: "Coming up", data: coming }] : []),
						...(past.length ? [{ title: "Earlier", data: past }] : []),
					];
					return (
						<SectionList
							sections={sections}
							keyExtractor={(a) => a.id}
							refreshControl={<RefreshControl refreshing={r.refreshing} onRefresh={r.refresh} tintColor={t.primary} />}
							ListEmptyComponent={<EmptyView icon="calendar-outline" title="No visits booked" />}
							renderSectionHeader={({ section }) => <SectionTitle>{section.title}</SectionTitle>}
							renderItem={({ item: a, index }) => (
								<Row
									divider={index > 0}
									icon="calendar-outline"
									title={`${formatWhen(a.starts_at, tz)}–${formatTime(a.ends_at, tz)}`}
									detail={[a.contact ?? "No name", a.what ?? "Visit"].join(" · ")}
									right={<Pill label={plainWord(a.status)} tone={statusTone(a.status)} />}
									testID={`visit-${a.id}`}
								/>
							)}
						/>
					);
				}}
			</Loaded>
		</Screen>
	);
}
