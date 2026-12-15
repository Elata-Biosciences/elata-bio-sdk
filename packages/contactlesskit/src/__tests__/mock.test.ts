import { connectDev } from "@elata-biosciences/app-sdk/dev";
import type { AppManifestV1 } from "@elata-biosciences/app-sdk/dev";
import {
	ContactlessError,
	capabilityOf,
	contactlessGroups,
	discoverReadings,
	metricIdsOf,
	metricInfo,
	openContactless,
} from "../index";
import type { ContactlessGroup, MetricReading } from "../index";
import { mockCatalog, mockContactless, mockSensors, mockValue } from "../mock";

/**
 * Every grant group, end to end with no camera and no microphone: the app-sdk
 * dev host serves the mock's catalog and grants, the kit opens the port, and
 * the mock writes made-up values on it.
 */
const manifest = (groups: readonly ContactlessGroup[]): AppManifestV1 => {
	const sensors = mockSensors(groups);
	return {
		schema: "elata.app-manifest/v1",
		protocol: { versions: [1] },
		scopes: sensors.map((s) => `${s.capability}.read`),
		collections: [],
		sensors,
	} as unknown as AppManifestV1;
};

const closers: { close(): void }[] = [];
const mocks: { stop(): void }[] = [];
afterEach(() => {
	for (const m of mocks.splice(0)) m.stop();
	for (const c of closers.splice(0)) c.close();
});

async function setup(
	groups: readonly ContactlessGroup[] = contactlessGroups(),
	options: Parameters<typeof mockContactless>[0] = {},
) {
	const mock = mockContactless({ autoplay: false, ...options });
	mocks.push(mock);
	const app = await connectDev({
		manifest: manifest(groups),
		enableReserved: ["camera.read", "microphone.read"],
		devices: mock.devices,
	});
	closers.push(app);
	return { app, mock };
}

const until = async (check: () => boolean) => {
	for (let i = 0; i < 200 && !check(); i++)
		await new Promise((r) => setTimeout(r, 5));
	if (!check()) throw new Error("timed out");
};

describe("the mock host", () => {
	it("serves every group's metrics and features in the catalog", async () => {
		const { app } = await setup();
		const readings = await discoverReadings(app.catalog);
		expect(readings.metrics.length).toBe(mockCatalog().metrics.length);
		const served = new Set(readings.groups.map((g) => g.group));
		for (const g of contactlessGroups()) expect(served).toContain(g);
	});

	it("serves only what production serves, when asked to", async () => {
		const { app } = await setup(contactlessGroups(), { productionOnly: true });
		const readings = await discoverReadings(app.catalog);
		expect(readings.metrics.length).toBeLessThan(mockCatalog().metrics.length);
		for (const m of readings.metrics)
			expect(metricInfo(m.id)?.servedByDefault).toBe(true);
	});

	it("lists the typed groups and ids the app may open", async () => {
		const { app } = await setup(contactlessGroups(), { productionOnly: true });
		const readings = await discoverReadings(app.catalog);
		const camera = readings.grantableGroups("camera");
		expect(camera.length).toBeGreaterThan(0);
		for (const g of camera) expect(capabilityOf(g)).toBe("camera");
		// Groups production serves nothing of are not offered.
		for (const g of contactlessGroups("camera"))
			if (!metricIdsOf(g).some((id) => metricInfo(id).servedByDefault))
				expect(camera).not.toContain(g);
		const ids = readings.grantableMetrics("microphone");
		for (const id of ids) expect(metricInfo(id).capability).toBe("microphone");
		const session = await openContactless(app.devices, {
			capability: "camera",
			groups: camera,
		});
		closerFor(session);
		expect((await session.ready).groups).toEqual(camera);
	});

	for (const group of contactlessGroups()) {
		it(`delivers typed readings for ${group}`, async () => {
			const { app, mock } = await setup([group]);
			const capability = capabilityOf(group);
			const session = await openContactless(app.devices, {
				capability,
				groups: [group] as never,
			});
			closerFor(session);
			const port = await session.ready;
			expect(port.groups).toEqual([group]);
			const got: MetricReading[] = [];
			session.onGroup(group as never, (r: MetricReading) => got.push(r));
			mock.tick();
			const ids = metricIdsOf(group);
			await until(() => got.length >= ids.length);
			expect(new Set(got.map((r) => r.metricId))).toEqual(new Set(ids));
			for (const r of got) {
				expect(r.group).toBe(group);
				const info = metricInfo(r.metricId);
				expect(r.unit).toBe(info.unit);
				if (info.range && typeof r.value === "number") {
					expect(r.value).toBeGreaterThanOrEqual(info.range[0]);
					expect(r.value).toBeLessThanOrEqual(info.range[1]);
				}
				if (info.unit === "code") expect(typeof r.label).toBe("string");
			}
		});
	}

	it("sends live and beat when camera.heart is granted", async () => {
		const { app, mock } = await setup(["camera.heart"]);
		const session = await openContactless(app.devices, {
			capability: "camera",
			groups: ["camera.heart"],
		});
		closerFor(session);
		await session.ready;
		const types: string[] = [];
		session.on("live", (m) => types.push(m.type));
		session.on("beat", (m) => types.push(m.type));
		mock.tick();
		await until(() => types.length >= 2);
		expect(types.sort()).toEqual(["beat", "live"]);
	});

	it("delivers one metric with onMetric, and its own values when given", async () => {
		const { app, mock } = await setup(["camera.heart"], {
			values: { "rppg.pulse_rate_bpm": () => 72 },
		});
		const session = await openContactless(app.devices, {
			capability: "camera",
			metrics: ["rppg.pulse_rate_bpm"],
		});
		closerFor(session);
		await session.ready;
		const got: MetricReading<"rppg.pulse_rate_bpm">[] = [];
		session.onMetric("rppg.pulse_rate_bpm", (r) => got.push(r));
		const inGroup: string[] = [];
		session.onGroup("camera.heart", (r) => inGroup.push(r.metricId));
		mock.tick();
		await until(() => got.length >= 1);
		expect(got[0]).toMatchObject({ metricId: "rppg.pulse_rate_bpm", value: 72, unit: "bpm" });
		// Only the one metric was asked for, so the group handler sees only it.
		expect(new Set(inGroup)).toEqual(new Set(["rppg.pulse_rate_bpm"]));
	});

	it("refuses a handler for what the session did not ask for", async () => {
		const { app } = await setup(["camera.heart", "camera.expression"]);
		const session = await openContactless(app.devices, {
			capability: "camera",
			groups: ["camera.heart"],
		});
		closerFor(session);
		const other = metricIdsOf("camera.expression")[0];
		expect(() => session.onMetric(other as never, () => {})).toThrow(ContactlessError);
		expect(() => session.onGroup("camera.expression", () => {})).toThrow(
			expect.objectContaining({ code: "invalid_argument" }),
		);
		expect(() => session.onMetric("made.up" as never, () => {})).toThrow(ContactlessError);
	});

	it("stops sending once the app closes the session", async () => {
		const { app, mock } = await setup(["microphone.quality"]);
		const session = await openContactless(app.devices, {
			capability: "microphone",
			groups: ["microphone.quality"],
		});
		await session.ready;
		expect(mock.sessions()).toHaveLength(1);
		session.close();
		await until(() => mock.sessions().length === 0);
	});
});

describe("mockValue", () => {
	it("stays in range, is the same for the same time, and gives whole codes", () => {
		for (const g of contactlessGroups())
			for (const id of metricIdsOf(g)) {
				const info = metricInfo(id);
				for (const t of [0, 1234, 60_000]) {
					const v = mockValue(id, t);
					expect(Number.isFinite(v)).toBe(true);
					expect(mockValue(id, t)).toBe(v);
					if (info.range) {
						expect(v).toBeGreaterThanOrEqual(info.range[0]);
						expect(v).toBeLessThanOrEqual(info.range[1]);
					}
					if (info.unit === "code") expect(Number.isInteger(v)).toBe(true);
				}
			}
	});
});

function closerFor(session: { close(): void }) {
	closers.unshift(session);
}
