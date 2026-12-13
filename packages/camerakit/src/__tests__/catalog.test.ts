import {
	MAX_CATALOG_LIMIT,
	clampCatalogLimit,
	parseCatalogPage,
	readCatalogFeature,
	readCatalogMetric,
} from "../index";

describe("catalog metrics", () => {
	it("reads the required fields", () => {
		expect(readCatalogMetric({ id: "a.b", version: 1, unit: "bpm", group: "g" })).toEqual({
			id: "a.b",
			version: 1,
			unit: "bpm",
			group: "g",
		});
	});

	it("accepts an empty unit string for unitless metrics", () => {
		expect(readCatalogMetric({ id: "a", version: 1, unit: "", group: "g" })).not.toBeNull();
	});

	it("keeps optional fields and labels when valid, ignores them when not", () => {
		const full = readCatalogMetric({
			id: "a",
			version: 3,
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
		const bad = readCatalogMetric({ id: "a", version: 1, unit: "x", group: "g", status: 7, labels: [1] });
		expect(bad).toEqual({ id: "a", version: 1, unit: "x", group: "g" });
	});

	it("rejects missing or invalid required fields", () => {
		expect(readCatalogMetric({ version: 1, unit: "x", group: "g" })).toBeNull();
		expect(readCatalogMetric({ id: "a", version: 0, unit: "x", group: "g" })).toBeNull();
		expect(readCatalogMetric("a")).toBeNull();
	});
});

describe("catalog features", () => {
	it("reads a feature with a shape", () => {
		expect(
			readCatalogFeature({ kind: "k", kindVersion: 1, group: "g", shape: [33, 4] }),
		).toEqual({ kind: "k", kindVersion: 1, group: "g", shape: [33, 4] });
	});

	it("rejects empty or non-positive shapes", () => {
		expect(readCatalogFeature({ kind: "k", kindVersion: 1, group: "g", shape: [] })).toBeNull();
		expect(readCatalogFeature({ kind: "k", kindVersion: 1, group: "g", shape: [0] })).toBeNull();
		expect(readCatalogFeature({ kind: "k", kindVersion: 1, group: "g", shape: [1.5] })).toBeNull();
	});
});

describe("parseCatalogPage", () => {
	it("skips malformed entries and keeps the rest", () => {
		const page = parseCatalogPage({
			metrics: [{ id: "a", version: 1, unit: "x", group: "g" }, { nope: true }, null],
			features: [{ kind: "k", kindVersion: 1, group: "g", shape: [2] }, 5],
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
