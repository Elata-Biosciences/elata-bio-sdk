import { discoverReadings } from "../index";

const metric = (id: string, group: string, capability: string) => ({
	id,
	version: 1,
	capability,
	unit: "bpm",
	group,
});

const PAGES: Record<string, unknown> = {
	"": {
		metrics: [
			metric("a.one", "camera.heart", "camera"),
			metric("a.two", "camera.heart", "camera"),
			{ id: "broken" },
		],
		features: [],
		nextCursor: "p2",
	},
	p2: {
		metrics: [metric("m.one", "microphone.voice", "microphone")],
		features: [
			{
				kind: "spectrum",
				kindVersion: 1,
				capability: "microphone",
				group: "microphone.voice",
				shape: [8],
			},
		],
	},
};

function source() {
	const calls: unknown[] = [];
	return {
		calls,
		list: async (params?: { limit?: number; cursor?: string }) => {
			calls.push(params);
			return PAGES[params?.cursor ?? ""] as never;
		},
	};
}

describe("discoverReadings", () => {
	it("reads every page from app.catalog and skips bad entries", async () => {
		const s = source();
		const readings = await discoverReadings(s);
		expect(readings.metrics.map((m) => m.id)).toEqual(["a.one", "a.two", "m.one"]);
		expect(readings.features).toHaveLength(1);
		expect(s.calls).toHaveLength(2);
	});

	it("looks readings up by id and by sensor", async () => {
		const readings = await discoverReadings(source());
		expect(readings.has("a.one")).toBe(true);
		expect(readings.has("heart_rate")).toBe(false);
		expect(readings.metric("m.one")?.group).toBe("microphone.voice");
		expect(readings.capabilities()).toEqual(["camera", "microphone"]);
		expect(readings.metricIds("camera")).toEqual(["a.one", "a.two"]);
		expect(readings.groupNames("camera")).toEqual(["camera.heart"]);
		expect(readings.groupNames("microphone")).toEqual(["microphone.voice"]);
		expect(readings.groupNames("headband")).toEqual([]);
		expect(readings.groups.map((g) => g.group)).toEqual([
			"camera.heart",
			"microphone.voice",
		]);
	});

	it("still takes a device channel and a capability filter", async () => {
		const s = source();
		const readings = await discoverReadings(
			{ catalog: s.list } as never,
			{ capability: "microphone" },
		);
		expect(readings.capabilities()).toEqual(["microphone"]);
		expect(readings.has("a.one")).toBe(false);
	});

	it("rejects when the host sends a page that is not a catalog", async () => {
		await expect(
			discoverReadings({ list: async () => 5 as never }),
		).rejects.toMatchObject({ code: "invalid_message" });
	});

	it("passes the host's refusal through", async () => {
		await expect(
			discoverReadings({
				list: async () => {
					throw Object.assign(new Error("x"), { code: "capability_unsupported" });
				},
			}),
		).rejects.toMatchObject({ code: "capability_unsupported" });
	});
});
