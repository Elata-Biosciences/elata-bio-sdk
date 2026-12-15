/**
 * Minimal app for the `camera.body` group: Body movement, for example a sit-to-stand test.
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
		groups: ["camera.body"],
		purpose: "Body movement, for example a sit-to-stand test.",
	},
];

export async function start(
	app: ElataApp,
	show: (name: string, value: unknown, unit: string | null) => void,
) {
	const session = await openContactless(app.devices, {
		capability: "camera",
		groups: ["camera.body"],
	});

	// A value typed by its id: unit, range and quality come with it.
	session.onMetric("pose.sit_to_stand.rise_count", (r) => {
		if (r.value === null) return; // excluded window: r.exclusionReason says why
		show("pose.sit_to_stand.rise_count", r.value, r.unit);
	});

	// One more metric of the group, by its id.
	session.onMetric("pose.sit_to_stand.phase", (r) => {
		show("pose.sit_to_stand.phase", r.label ?? r.value, r.unit);
	});

	await session.ready; // rejects if the person says no
	return session; // session.close() stops the camera
}
