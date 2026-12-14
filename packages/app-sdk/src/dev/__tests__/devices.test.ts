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

	describe("a headband", () => {
		const headbandManifest = manifest({
			scopes: ["headband.read"],
			sensors: [
				{
					capability: "headband",
					groups: ["headband.eeg"],
					purpose: "Show your focus.",
				},
			],
		});
		const headbandCatalog = {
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
		const eventsOf = (app: { devices: { onEvent: (fn: (e: { event: string; data: unknown; port?: MessagePort }) => unknown) => () => void } }) => {
			const events: { event: string; data: unknown; port?: MessagePort }[] = [];
			app.devices.onEvent((e) => {
				events.push(e);
			});
			return events;
		};
		const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

		it("speaks elata.devices and states the granted groups", async () => {
			const app = await connectDev({
				manifest: headbandManifest,
				enableReserved: SENSOR_SCOPES,
				devices: { catalog: headbandCatalog },
			});
			open.push(app);
			const events = eventsOf(app as never);
			await app.devices.open({ capability: "headband", groups: ["headband.eeg"] });
			await settle();
			const opened = events.find((e) => e.event === "devices.opened");
			expect(opened?.data).toMatchObject({
				capability: "headband",
				kitProtocol: { name: "elata.devices", version: 1 },
				groups: ["headband.eeg"],
			});
			opened?.port?.close();
		});

		it("waits in acquiring until the person clicks Connect, however long that takes", async () => {
			const app = await connectDev({
				manifest: headbandManifest,
				enableReserved: SENSOR_SCOPES,
				devices: { catalog: headbandCatalog, connectByClick: ["headband"] },
			});
			open.push(app);
			const events = eventsOf(app as never);
			const answer = await app.devices.open({
				capability: "headband",
				groups: ["headband.eeg"],
			});
			expect(answer.state).toBe("acquiring");
			await settle();
			expect(events.map((e) => e.event)).toEqual(["devices.state"]);
			expect(events[0]?.data).toEqual({ capability: "headband", state: "acquiring" });
			expect(app.target.deviceSessions("dev-app")).toHaveLength(0);
			expect(app.target.connectDevice("dev-app", "camera")).toBe(false);
			expect(app.target.connectDevice("dev-app", "headband")).toBe(true);
			await settle();
			expect(events.map((e) => e.event)).toEqual([
				"devices.state",
				"devices.opened",
				"devices.state",
			]);
			expect(app.target.deviceSessions("dev-app")).toHaveLength(1);
			expect(app.target.connectDevice("dev-app", "headband")).toBe(false);
			events[1]?.port?.close();
		});

		it("states the groups the person switched off when it revokes", async () => {
			const sessions: { revoke(groups?: readonly string[]): void }[] = [];
			const app = await connectDev({
				manifest: headbandManifest,
				enableReserved: SENSOR_SCOPES,
				devices: { catalog: headbandCatalog, onOpen: (s) => sessions.push(s) },
			});
			open.push(app);
			const events = eventsOf(app as never);
			await app.devices.open({ capability: "headband", groups: ["headband.eeg"] });
			await settle();
			sessions[0]?.revoke(["headband.eeg"]);
			await settle();
			expect(events.at(-1)).toEqual({
				event: "devices.revoked",
				data: { capability: "headband", groups: ["headband.eeg"] },
			});
		});
	});
});
