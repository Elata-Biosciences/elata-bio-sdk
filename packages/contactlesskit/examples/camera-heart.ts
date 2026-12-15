/**
 * Minimal app for the `camera.heart` group: Pulse and breathing rate from the camera.
 *
 * Manifest: the `camera.read` scope and a `sensors` entry for this group (see
 * `sensors` below). The person grants the group when the app opens the port;
 * the host sends derived numbers only, never frames.
 *
 * Try it without a camera: pass `mockContactless().devices` to app-sdk's dev host
 * (see the README, "Test without a camera or microphone").
 */
import type { ElataApp } from "@elata-biosciences/app-sdk";
import { openContactless } from "@elata-biosciences/contactlesskit";

export const sensors = [
	{
		capability: "camera",
		groups: ["camera.heart"],
		purpose: "Pulse and breathing rate from the camera.",
	},
];

export async function start(
	app: ElataApp,
	show: (name: string, value: unknown, unit: string | null) => void,
) {
	const session = await openContactless(app.devices, {
		capability: "camera",
		groups: ["camera.heart"],
	});

	// A value typed by its id: unit, range and quality come with it.
	session.onMetric("rppg.pulse_rate_bpm", (r) => {
		if (r.value === null) return; // excluded window: r.exclusionReason says why
		show("rppg.pulse_rate_bpm", r.value, r.unit);
	});

	// One more metric of the group, by its id.
	session.onMetric("rppg.resp_rate_brpm", (r) => {
		show("rppg.resp_rate_brpm", r.label ?? r.value, r.unit);
	});
	// The camera.heart port also streams the live pulse and each beat.
	session.on("live", (m) => show("live heart rate", m.heartRate, "bpm"));

	await session.ready; // rejects if the person says no
	return session; // session.close() stops the camera
}
