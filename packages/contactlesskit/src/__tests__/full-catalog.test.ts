import {
	groupCatalog,
	loadCatalog,
	openContactless,
	parseContactlessMessage,
} from "../index";

/**
 * The host serves a few hundred metrics in a few dozen groups, and it adds
 * more over time. Nothing in this package names a metric or a group, so a
 * catalog of any size and shape has to flow through with no code change. The
 * ids below are generated, on purpose: they are not the lab's.
 */
const GROUPS: { group: string; capability: string; count: number }[] = [
	...[46, 51, 41, 117, 35, 26, 11].map((count, i) => ({
		group: `camera.g${i}`,
		capability: "camera",
		count,
	})),
	...[14, 15, 49, 13, 20].map((count, i) => ({
		group: `microphone.g${i}`,
		capability: "microphone",
		count,
	})),
	{ group: "combined", capability: "camera", count: 27 },
	{ group: "interaction.tasks", capability: "interaction", count: 16 },
	{ group: "headband.eeg", capability: "headband", count: 67 },
	{ group: "body-sensor.reference", capability: "body-sensor", count: 17 },
	{ group: "host-diagnostics", capability: "camera", count: 1 },
];

const TOTAL = GROUPS.reduce((n, g) => n + g.count, 0);

function buildCatalog() {
	const metrics: Record<string, unknown>[] = [];
	for (const g of GROUPS)
		for (let i = 0; i < g.count; i++)
			metrics.push({
				id: `${g.group.replace(/-/g, "_")}.m${i}`,
				version: 1,
				capability: g.capability,
				unit: i % 5 === 0 ? "code" : i % 3 === 0 ? null : "ms",
				group: g.group,
				measurementClass: "model-inferred",
				evidenceBasis: "exploratory",
				status: "unvalidated",
				claimLevel: "no-claim",
				...(i % 5 === 0 ? { labels: ["a", "b", "c"] } : {}),
			});
	return metrics;
}

function pagedChannel(all: Record<string, unknown>[], pageLimit = 100) {
	return {
		catalog: async (p: { limit?: number; cursor?: string }) => {
			const start = p.cursor ? Number(p.cursor) : 0;
			const size = Math.min(p.limit ?? pageLimit, pageLimit);
			const end = Math.min(start + size, all.length);
			return {
				metrics: all.slice(start, end),
				features: [],
				...(end < all.length ? { nextCursor: String(end) } : {}),
			};
		},
	} as never;
}

describe("a full catalog", () => {
	it("reads every metric across pages, with no id in the client", async () => {
		const all = buildCatalog();
		expect(all.length).toBe(TOTAL);
		const loaded = await loadCatalog(pagedChannel(all, 100));
		expect(loaded.metrics.length).toBe(TOTAL);
		expect(new Set(loaded.metrics.map((m) => m.id)).size).toBe(TOTAL);
	});

	it("groups it by what the catalog says, host-only groups included", async () => {
		const loaded = await loadCatalog(pagedChannel(buildCatalog(), 500));
		const groups = groupCatalog(loaded);
		expect(groups.map((g) => g.group)).toEqual(GROUPS.map((g) => g.group));
		for (const spec of GROUPS) {
			const g = groups.find((x) => x.group === spec.group);
			expect(g?.metrics.length).toBe(spec.count);
			expect(g?.capability).toBe(spec.capability);
		}
	});

	it("keeps categorical labels and evidence on every entry", async () => {
		const loaded = await loadCatalog(pagedChannel(buildCatalog(), 500));
		const coded = loaded.metrics.filter((m) => m.unit === "code");
		expect(coded.length).toBeGreaterThan(0);
		for (const m of coded) expect(m.labels).toEqual(["a", "b", "c"]);
		for (const m of loaded.metrics) {
			expect(m.status).toBe("unvalidated");
			expect(m.claimLevel).toBe("no-claim");
		}
	});

	it("picks a capability's groups without naming one", async () => {
		const loaded = await loadCatalog(pagedChannel(buildCatalog(), 500));
		const cameraGroups = groupCatalog(loaded)
			.filter((g) => g.capability === "camera")
			.map((g) => g.group);
		expect(cameraGroups).toContain("combined");
		expect(cameraGroups.filter((g) => g.startsWith("camera."))).toHaveLength(7);
	});

	it("asks for whole groups in one devices.open", async () => {
		const sent: unknown[] = [];
		const channel = {
			open: async (p: unknown) => {
				sent.push(p);
				return { state: "prompt" };
			},
			onEvent: () => () => undefined,
		} as never;
		await openContactless(channel, {
			capability: "camera",
			groups: GROUPS.filter((g) => g.capability === "camera").map(
				(g) => g.group,
			),
			features: ["face.blendshapes"],
			intent: "monitor",
			durationS: 300,
			hints: { lowLight: true },
		});
		expect(sent).toEqual([
			{
				capability: "camera",
				groups: [
					"camera.g0",
					"camera.g1",
					"camera.g2",
					"camera.g3",
					"camera.g4",
					"camera.g5",
					"camera.g6",
					"combined",
					"host-diagnostics",
				],
				features: ["face.blendshapes"],
				intent: "monitor",
				durationS: 300,
				hints: { lowLight: true },
			},
		]);
	});

	it("refuses an open that names neither metrics nor groups", async () => {
		const channel = {
			open: async () => ({ state: "prompt" }),
			onEvent: () => () => undefined,
		} as never;
		await expect(
			openContactless(channel, { capability: "camera" }),
		).rejects.toMatchObject({ code: "invalid_argument" });
	});

	it("reads a live metric message for every generated metric", () => {
		let read = 0;
		for (const m of buildCatalog()) {
			const msg = parseContactlessMessage(
				{
					proto: "elata.contactless/1",
					type: "metric",
					seq: ++read,
					tMs: 1000,
					metricId: m.id,
					metricVersion: 1,
					windowMs: 1000,
					value: m.unit === "code" ? 1 : 0.5,
					quality: 0.9,
					coverage: 1,
					evidence: { status: "unvalidated", claimLevel: "no-claim" },
				},
				"camera",
			);
			expect(msg).toMatchObject({ type: "metric", metricId: m.id });
		}
		expect(read).toBe(TOTAL);
	});
});
