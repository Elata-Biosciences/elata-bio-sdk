/**
 * Minimal app for the `camera.quality` group: Capture quality: frame rate and timing, to tell the person to fix their setup.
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
		groups: ["camera.quality"],
		purpose:
			"Capture quality: frame rate and timing, to tell the person to fix their setup.",
	},
];

export async function start(
	app: ElataApp,
	show: (name: string, value: unknown, unit: string | null) => void,
) {
	const session = await openContactless(app.devices, {
		capability: "camera",
		groups: ["camera.quality"],
	});

	// A value typed by its id: unit, range and quality come with it.
	session.onMetric("capture.video.fps", (r) => {
		if (r.value === null) return; // excluded window: r.exclusionReason says why
		show("capture.video.fps", r.value, r.unit);
	});

	// Or every value of the group at once.
	session.onGroup("camera.quality", (r) => {
		show(r.metricId, r.value, r.unit);
	});

	await session.ready; // rejects if the person says no
	return session; // session.close() stops the camera
}
