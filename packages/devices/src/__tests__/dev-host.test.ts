import { connectDev } from "@elata-biosciences/app-sdk/dev";
import { SENSOR_SCOPES } from "@elata-biosciences/app-sdk/protocol";
import type { AppManifestV1 } from "@elata-biosciences/app-sdk/protocol";
import { createDevicesClient } from "../index";

const manifest: AppManifestV1 = {
	schema: "elata.app-manifest/v1",
	protocol: { versions: [1] },
	scopes: ["headband.read"],
	collections: [],
	sensors: [
		{
			capability: "headband",
			groups: ["headband.eeg"],
			purpose: "Show how calm your signal looks.",
		},
	],
};

const catalog = {
	metrics: [
		{
			id: "eeg.alpha_relative_power",
			version: 1,
			capability: "headband",
			unit: null,
			group: "headband.eeg",
		},
	],
};

const until = async (check: () => boolean) => {
	for (let i = 0; i < 50 && !check(); i++)
		await new Promise((resolve) => setTimeout(resolve, 0));
};

describe("devices client against the app-sdk dev host", () => {
	it("waits in acquiring until Connect, then reads derived values over the port", async () => {
		const app = await connectDev({
			manifest,
			enableReserved: SENSOR_SCOPES,
			devices: { catalog, connectByClick: ["headband"] },
		});
		try {
			const devices = createDevicesClient(app.devices);
			const headband = await devices.open({
				capability: "headband",
				groups: ["headband.eeg"],
				intent: "monitor",
			});
			await until(() => headband.deviceState === "acquiring");
			expect(headband.deviceState).toBe("acquiring");
			expect(headband.port).toBeNull();

			const values: string[] = [];
			headband.on("metric", (m) => values.push(`${m.channel}=${m.value}`));
			expect(app.target.connectDevice("dev-app", "headband")).toBe(true);
			const info = await headband.ready;
			expect(info.kitProtocol).toEqual({ name: "elata.devices", version: 1 });
			expect(info.groups).toEqual(["headband.eeg"]);

			const [session] = app.target.deviceSessions("dev-app");
			session?.port.postMessage({
				proto: "elata.devices/1",
				type: "metric",
				seq: 1,
				tMs: 2000,
				metricId: "eeg.alpha_relative_power",
				metricVersion: 1,
				channel: "af7",
				windowMs: 2000,
				value: 0.4,
				quality: 0.9,
				coverage: 1,
				evidence: { status: "unvalidated", claimLevel: "no-claim" },
			});
			await until(() => values.length > 0);
			expect(values).toEqual(["af7=0.4"]);
			headband.close();
		} finally {
			app.close();
		}
	});
});
