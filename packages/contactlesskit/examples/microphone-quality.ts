/**
 * Minimal app for the `microphone.quality` group: Recording quality: clipping and noise, to tell the person to fix their setup.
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
		groups: ["microphone.quality"],
		purpose:
			"Recording quality: clipping and noise, to tell the person to fix their setup.",
	},
];

export async function start(
	app: ElataApp,
	show: (name: string, value: unknown, unit: string | null) => void,
) {
	const session = await openContactless(app.devices, {
		capability: "microphone",
		groups: ["microphone.quality"],
	});

	// A value typed by its id: unit, range and quality come with it.
	session.onMetric("audio.clipping_fraction", (r) => {
		if (r.value === null) return; // excluded window: r.exclusionReason says why
		show("audio.clipping_fraction", r.value, r.unit);
	});

	// Or every value of the group at once.
	session.onGroup("microphone.quality", (r) => {
		show(r.metricId, r.value, r.unit);
	});

	await session.ready; // rejects if the person says no
	return session; // session.close() stops the microphone
}
