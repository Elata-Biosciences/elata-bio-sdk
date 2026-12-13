import {
	MAX_CATALOG_LIMIT,
	clampCatalogLimit,
	parseCatalogPage,
	readCatalogFeature,
	readCatalogMetric,
} from "../index";

describe("catalog metrics", () => {
	it("reads the required fields", () => {
		expect(readCatalogMetric({ id: "a.b", version: 1, capability: "camera", unit: "bpm", group: "g" })).toEqual({
			id: "a.b",
			version: 1,
			capability: "camera",
			unit: "bpm",
			group: "g",
		});
	});

	it("reads a null unit as dimensionless and keeps it null", () => {
		expect(
			readCatalogMetric({ id: "a", version: 1, capability: "camera", unit: null, group: "g" }),
		).toEqual({ id: "a", version: 1, capability: "camera", unit: null, group: "g" });
	});

	it("rejects a missing or non-string unit", () => {
		expect(readCatalogMetric({ id: "a", version: 1, capability: "camera", group: "g" })).toBeNull();
		expect(readCatalogMetric({ id: "a", version: 1, capability: "camera", unit: 5, group: "g" })).toBeNull();
	});

	it("keeps optional fields and labels when valid, ignores them when not", () => {
		const full = readCatalogMetric({
			id: "a",
			version: 3,
			capability: "microphone",
			unit: "x",
			group: "g",
			measurementClass: "derived",
			evidenceBasis: "internal",
			status: "experimental",
			claimLevel: "no-claim",
			finding: "text",
			labels: ["one", "two"],
		});
		expect(full).toMatchObject({ status: "experimental", labels: ["one", "two"] });
		const bad = readCatalogMetric({ id: "a", version: 1, capability: "camera", unit: "x", group: "g", status: 7, labels: [1] });
		expect(bad).toEqual({ id: "a", version: 1, capability: "camera", unit: "x", group: "g" });
	});

	it("requires a capability and keeps one it has not seen", () => {
		const base = { id: "a", version: 1, unit: "x", group: "g" };
		expect(readCatalogMetric(base)).toBeNull();
		expect(readCatalogMetric({ ...base, capability: "" })).toBeNull();
		expect(readCatalogMetric({ ...base, capability: 3 })).toBeNull();
		expect(readCatalogMetric({ ...base, capability: "microphone" })).toMatchObject({
			capability: "microphone",
		});
		expect(readCatalogMetric({ ...base, capability: "future-sensor" })).toMatchObject({
			capability: "future-sensor",
		});
	});

	it("rejects missing or invalid required fields", () => {
		expect(readCatalogMetric({ version: 1, capability: "camera", unit: "x", group: "g" })).toBeNull();
		expect(readCatalogMetric({ id: "a", version: 0, capability: "camera", unit: "x", group: "g" })).toBeNull();
		expect(readCatalogMetric("a")).toBeNull();
	});
});

describe("catalog features", () => {
	it("reads a feature with a shape", () => {
		expect(
			readCatalogFeature({ kind: "k", kindVersion: 1, capability: "camera", group: "g", shape: [33, 4] }),
		).toEqual({ kind: "k", kindVersion: 1, capability: "camera", group: "g", shape: [33, 4] });
	});

	it("reads labels as {axis, names}[] and ignores a flat list", () => {
		const base = { kind: "k", kindVersion: 1, capability: "camera", group: "g", shape: [3, 2] };
		const labels = [{ axis: 0, names: ["a", "b", "c"] }, { axis: 1, names: ["x", "y"] }];
		expect(readCatalogFeature({ ...base, labels })).toEqual({ ...base, labels });
		expect(readCatalogFeature({ ...base, labels: ["a", "b"] })).toEqual(base);
		expect(readCatalogFeature({ ...base, labels: [{ axis: -1, names: ["a"] }] })).toEqual(base);
		expect(readCatalogFeature({ ...base, labels: [{ axis: 0, names: [1] }] })).toEqual(base);
		expect(readCatalogFeature({ ...base, labels: [{ axis: 2, names: ["a"] }] })).toEqual(base);
	});

	it("requires a capability on a feature kind", () => {
		const base = { kind: "k", kindVersion: 1, group: "g", shape: [2] };
		expect(readCatalogFeature(base)).toBeNull();
		expect(readCatalogFeature({ ...base, capability: "microphone" })).toMatchObject({
			capability: "microphone",
		});
	});

	it("rejects empty or non-positive shapes", () => {
		expect(readCatalogFeature({ kind: "k", kindVersion: 1, capability: "camera", group: "g", shape: [] })).toBeNull();
		expect(readCatalogFeature({ kind: "k", kindVersion: 1, capability: "camera", group: "g", shape: [0] })).toBeNull();
		expect(readCatalogFeature({ kind: "k", kindVersion: 1, capability: "camera", group: "g", shape: [1.5] })).toBeNull();
	});
});

describe("parseCatalogPage", () => {
	it("skips malformed entries and keeps the rest", () => {
		const page = parseCatalogPage({
			metrics: [{ id: "a", version: 1, capability: "camera", unit: "x", group: "g" }, { nope: true }, null],
			features: [{ kind: "k", kindVersion: 1, capability: "camera", group: "g", shape: [2] }, 5],
			nextCursor: "c1",
		});
		expect(page?.metrics).toHaveLength(1);
		expect(page?.features).toHaveLength(1);
		expect(page?.nextCursor).toBe("c1");
	});

	it("returns empty lists when the arrays are missing, and no cursor on the last page", () => {
		expect(parseCatalogPage({})).toEqual({ metrics: [], features: [] });
	});

	it("returns null for a non-object result", () => {
		expect(parseCatalogPage(null)).toBeNull();
		expect(parseCatalogPage([])).toBeNull();
	});
});

describe("clampCatalogLimit", () => {
	it("clamps into 1..MAX_CATALOG_LIMIT", () => {
		expect(clampCatalogLimit(undefined)).toBe(MAX_CATALOG_LIMIT);
		expect(clampCatalogLimit(0)).toBe(1);
		expect(clampCatalogLimit(10.9)).toBe(10);
		expect(clampCatalogLimit(10_000)).toBe(MAX_CATALOG_LIMIT);
		expect(clampCatalogLimit(Number.NaN)).toBe(MAX_CATALOG_LIMIT);
	});
});
