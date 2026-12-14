import { connectDev } from "../index";
import { SENSOR_SCOPES } from "../../protocol/index";
import type { AppManifestV1 } from "../../protocol/index";

const manifest = (over: Partial<AppManifestV1> = {}): AppManifestV1 => ({
	schema: "elata.app-manifest/v1",
	protocol: { versions: [1] },
	scopes: ["camera.read"],
	collections: [],
	sensors: [
		{
			capability: "camera",
			groups: ["camera.heart"],
			purpose: "Show your heart rate.",
		},
	],
	...over,
});

const catalog = {
	metrics: Array.from({ length: 7 }, (_, i) => ({
		id: `camera.m${i}`,
		version: 1,
		capability: "camera",
		unit: null,
		group: i < 5 ? "camera.heart" : "host-diagnostics",
	})),
	features: [
		{
			kind: "face.blendshapes",
			kindVersion: 1,
			capability: "camera",
			group: "camera.heart",
			shape: [52],
		},
	],
};

const open: { close(): void }[] = [];
afterEach(() => {
	for (const a of open.splice(0)) a.close();
});

describe("dev host sensors", () => {
	it("answers capability_unsupported when it simulates none", async () => {
		const app = await connectDev({ manifest: manifest(), enableReserved: SENSOR_SCOPES });
		open.push(app);
		await expect(
			app.devices.open({ capability: "camera", groups: ["camera.heart"] }),
		).rejects.toMatchObject({ code: "capability_unsupported" });
		await expect(app.devices.catalog()).rejects.toMatchObject({
			code: "capability_unsupported",
		});
	});

	it("pages one cursor over metrics, then features, and hides host-only groups", async () => {
		const app = await connectDev({
			manifest: manifest(),
			enableReserved: SENSOR_SCOPES,
			devices: { catalog },
		});
		open.push(app);
		const metrics: unknown[] = [];
		const features: unknown[] = [];
		let cursor: string | undefined;
		let pages = 0;
		do {
			const page = await app.devices.catalog({ limit: 2, ...(cursor ? { cursor } : {}) });
			metrics.push(...page.metrics);
			features.push(...page.features);
			cursor = page.nextCursor;
			pages++;
		} while (cursor);
		expect(metrics).toHaveLength(5);
		expect(features).toHaveLength(1);
		expect(pages).toBe(3);
	});

	it("rejects a cursor it did not issue", async () => {
		const app = await connectDev({
			manifest: manifest(),
			enableReserved: SENSOR_SCOPES,
			devices: { catalog },
		});
		open.push(app);
		await expect(
			app.devices.catalog({ cursor: "9999" }),
		).rejects.toMatchObject({ code: "invalid_message" });
	});

	it("delivers the port with devices.opened and the granted metrics to the host", async () => {
		const sessions: { metrics: readonly string[] }[] = [];
		const app = await connectDev({
			manifest: manifest(),
			enableReserved: SENSOR_SCOPES,
			devices: { catalog, onOpen: (s) => sessions.push(s) },
		});
		open.push(app);
		const events: string[] = [];
		const port = new Promise<MessagePort>((resolve) => {
			app.devices.onEvent((e) => {
				events.push(e.event);
				if (e.event === "devices.opened") resolve(e.port);
			});
		});
		const answer = await app.devices.open({
			capability: "camera",
			groups: ["camera.heart"],
		});
		expect(answer.state).toBe("acquiring");
		const p = await port;
		expect(typeof p.postMessage).toBe("function");
		p.close();
		expect(sessions[0]?.metrics).toEqual([
			"camera.m0",
			"camera.m1",
			"camera.m2",
			"camera.m3",
			"camera.m4",
		]);
		expect(events[0]).toBe("devices.opened");
	});
});
