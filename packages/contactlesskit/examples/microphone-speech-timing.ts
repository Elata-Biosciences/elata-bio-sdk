/**
 * Minimal app for the `microphone.speech_timing` group: Speech timing: how much of the time the person speaks, and their pauses.
 *
 * Manifest: the `microphone.read` scope and a `sensors` entry for this group (see
 * `sensors` below). The person grants the group when the app opens the port;
 * the host sends derived numbers only, never audio.
 *
 * Try it without a microphone: pass `mockContactless().devices` to app-sdk's dev host
 * (see the README, "Test without a camera or microphone").
 */
import type { ElataApp } from "@elata-biosciences/app-sdk";
import { openContactless } from "@elata-biosciences/contactlesskit";

export const sensors = [
	{
		capability: "microphone",
		groups: ["microphone.speech_timing"],
		purpose:
			"Speech timing: how much of the time the person speaks, and their pauses.",
	},
];

export async function start(
	app: ElataApp,
	show: (name: string, value: unknown, unit: string | null) => void,
) {
	const session = await openContactless(app.devices, {
		capability: "microphone",
		groups: ["microphone.speech_timing"],
	});

	// A value typed by its id: unit, range and quality come with it.
	session.onMetric("audio.speech_occupancy", (r) => {
		if (r.value === null) return; // excluded window: r.exclusionReason says why
		show("audio.speech_occupancy", r.value, r.unit);
	});

	// One more metric of the group, by its id.
	session.onMetric("audio.pause_count", (r) => {
		show("audio.pause_count", r.label ?? r.value, r.unit);
	});

	await session.ready; // rejects if the person says no
	return session; // session.close() stops the microphone
}
