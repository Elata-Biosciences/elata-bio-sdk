/**
 * Minimal app for the `camera.scene` group: What is in view around the person (objects, not people).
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
		groups: ["camera.scene"],
		purpose: "What is in view around the person (objects, not people).",
	},
];

export async function start(
	app: ElataApp,
	show: (name: string, value: unknown, unit: string | null) => void,
) {
	const session = await openContactless(app.devices, {
		capability: "camera",
		groups: ["camera.scene"],
	});

	// A value typed by its id: unit, range and quality come with it.
	session.onMetric("context.laptop_in_frame", (r) => {
		if (r.value === null) return; // excluded window: r.exclusionReason says why
		show("context.laptop_in_frame", r.value, r.unit);
	});

	// Or every value of the group at once.
	session.onGroup("camera.scene", (r) => {
		show(r.metricId, r.value, r.unit);
	});

	await session.ready; // rejects if the person says no
	return session; // session.close() stops the camera
}
