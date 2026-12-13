import { useState } from "react";
import { ScrollView, View } from "react-native";
import type { DriverState } from "../api/types";
import { orNotSet } from "../lib/format";
import { useSession } from "../session/SessionContext";
import { Button, Card, ConfirmSheet, ErrorView, LoadingView, Pill, Row, Screen, ScreenHeader, SectionTitle, Txt } from "../ui/components";
import { space, useTheme } from "../ui/theme";

const DRIVER_WORDS: Record<DriverState, { label: string; tone: "good" | "sim" | "plain" }> = {
	on: { label: "On", tone: "good" },
	simulated: { label: "Simulated", tone: "sim" },
	off: { label: "Off", tone: "plain" },
};

function hostOf(url: string): string {
	return url.replace(/^https?:\/\//, "").replace(/\/m\/v1$/, "");
}

export default function SettingsScreen() {
	const t = useTheme();
	const { me, meError, reloadMe, pairing, unpair, mock } = useSession();
	const [confirm, setConfirm] = useState(false);
	return (
		<Screen>
			<ScreenHeader title="Settings" back />
			{!me && !meError ? (
				<LoadingView />
			) : !me ? (
				<ErrorView error={meError} onRetry={() => void reloadMe()} />
			) : (
				<ScrollView contentContainerStyle={{ paddingBottom: space.xxl }}>
					<SectionTitle>Paired computer</SectionTitle>
					<View style={{ paddingHorizontal: space.l }}>
						<Card style={{ padding: 0, gap: 0 }}>
							<Row icon="desktop-outline" title={mock ? "Practice computer (no real computer)" : pairing ? hostOf(pairing.baseUrl) : "Not paired"} detail="Computer" />
							<Row divider icon="phone-portrait-outline" title={me.device_name} detail="This phone" />
							<Row divider icon="business-outline" title={orNotSet(me.business.name)} detail="Business" />
							<Row divider icon="time-outline" title={me.business.timezone} detail="Times are shown in this timezone" />
							<Row divider icon="call-outline" title={orNotSet(me.business.phone)} detail="Business phone" />
						</Card>
					</View>

					<SectionTitle>Simulation</SectionTitle>
					<View style={{ paddingHorizontal: space.l }}>
						<Card tone={me.simulation ? "accent" : "plain"}>
							<Txt variant="heading">{me.simulation ? "Simulation is on" : "Simulation is off"}</Txt>
							<Txt muted>
								{me.simulation
									? "Nothing real is sent: no texts, emails, calls or payments leave the computer. Messages show as \"Simulated, not sent\". Turning this off is done on the computer."
									: "Approved messages and payments are real. Gandalf still asks before anything goes out."}
							</Txt>
						</Card>
					</View>

					<SectionTitle>Connections</SectionTitle>
					<View style={{ paddingHorizontal: space.l }}>
						<Card style={{ padding: 0, gap: 0 }}>
							{me.drivers.length === 0 ? (
								<Txt muted style={{ padding: space.l }}>
									None set up yet.
								</Txt>
							) : (
								me.drivers.map((d, i) => <Row divider={i > 0} key={d.name} title={d.name} right={<Pill label={DRIVER_WORDS[d.state]?.label ?? d.state} tone={DRIVER_WORDS[d.state]?.tone ?? "plain"} />} />)
							)}
						</Card>
						<Txt variant="small" muted style={{ paddingTop: space.s }}>
							Accounts, phone numbers and keys are set up on the computer, never from the phone.
						</Txt>
					</View>

					<SectionTitle>This phone</SectionTitle>
					<View style={{ paddingHorizontal: space.l, gap: space.s }}>
						<Button label="Unpair this phone" kind="danger" icon="unlink" onPress={() => setConfirm(true)} testID="unpair" />
						<Txt variant="small" muted>
							Unpairing forgets the computer on this phone. To cut the phone off from the computer side too, run pnpm phone:unpair on the computer.
						</Txt>
						<Txt variant="tiny" muted style={{ paddingTop: space.l, color: t.muted }}>
							Gandalf app 1.1.0 · phone contract v1 (as built) and v2
						</Txt>
					</View>
				</ScrollView>
			)}
			<ConfirmSheet
				visible={confirm}
				title="Unpair this phone?"
				detail="You'll need a new pairing code from the computer to connect again."
				confirmLabel="Unpair"
				danger
				onCancel={() => setConfirm(false)}
				onConfirm={() => {
					setConfirm(false);
					void unpair();
				}}
			/>
		</Screen>
	);
}
