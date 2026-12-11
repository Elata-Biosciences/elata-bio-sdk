import {
	EVIDENCE_BASES,
	upgradeLegacyObservation,
	validateManifest,
	validateMetricObservation,
} from "../index";

const manifest = (over: Record<string, unknown> = {}) => ({
	schema: "elata.app-manifest/v1",
	protocol: { versions: [1] },
	scopes: ["records", "sync.request"],
	collections: [
		{ name: "journal", dataClass: 1, merge: "lww" },
		{ name: "settings", dataClass: 2, merge: "lww" },
		{ name: "events", dataClass: 2, merge: "append" },
	],
	...over,
});

describe("manifest validation", () => {
	it("accepts a well-formed manifest", () => {
		expect(validateManifest(manifest()).ok).toBe(true);
	});

	it("accepts a manifest with no collections and no scopes", () => {
		expect(
			validateManifest(manifest({ scopes: [], collections: [] })).ok,
		).toBe(true);
	});

	it.each([
		["a wrong schema", { schema: "elata.app-manifest/v0" }],
		["no protocol versions", { protocol: { versions: [] } }],
		["an unknown scope", { scopes: ["records", "wallet.read"] }],
		["a repeated scope", { scopes: ["records", "records"] }],
		[
			"collections without the records scope",
			{ scopes: ["sync.request"] },
		],
		[
			"a repeated collection",
			{
				collections: [
					{ name: "a", dataClass: 2, merge: "lww" },
					{ name: "a", dataClass: 2, merge: "append" },
				],
			},
		],
		[
			"a raw-signal collection",
			{ collections: [{ name: "a", dataClass: 0, merge: "append" }] },
		],
		[
			"an unknown merge rule",
			{ collections: [{ name: "a", dataClass: 2, merge: "crdt" }] },
		],
		[
			"a bad collection name",
			{ collections: [{ name: "A b", dataClass: 2, merge: "lww" }] },
		],
	])("rejects %s", (_label, over) => {
		const result = validateManifest(manifest(over));
		expect(result.ok).toBe(false);
	});
});

const provenance = {
	schema: "elata.provenance/v1",
	engine: "wasm",
	algorithm: "eeg_band_power@1",
	configId: "cfg-1",
	packageVersion: "0.1.0",
	inputStreamIds: ["s1"],
	computedAtEpochMs: 1_700_000_000_000,
};

const observation = (over: Record<string, unknown> = {}) => ({
	schema: "elata.metric-observation/v1",
	observationId: "o1",
	sessionId: "sess1",
	metricId: "eeg.band_power.alpha.relative",
	metricVersion: "1.0.0",
	windowStartUs: 0,
	windowEndUs: 2_000_000,
	value: 0.4,
	unit: "ratio",
	quality: 0.9,
	coverage: 1,
	evidenceBasis: "direct-observable",
	measurementClass: "derived-deterministic",
	source: { kind: "eeg", deviceModel: "Muse S", deviceId: "dev_1" },
	observedAt: {
		startUtcMs: 1_700_000_000_000,
		endUtcMs: 1_700_000_002_000,
		tzOffsetMinutes: -300,
	},
	provenance,
	...over,
});

describe("metric observation validation", () => {
	it("accepts a measured value", () => {
		expect(validateMetricObservation(observation()).ok).toBe(true);
	});

	it("accepts a withheld value with its reason", () => {
		expect(
			validateMetricObservation(
				observation({ value: null, exclusionReason: "quality_gate_failed" }),
			).ok,
		).toBe(true);
	});

	it("accepts the explicit unknown values for legacy data", () => {
		expect(
			validateMetricObservation(
				observation({ evidenceBasis: "unknown", measurementClass: "unknown" }),
			).ok,
		).toBe(true);
	});

	it.each([
		["a withheld value with no reason", { value: null }],
		[
			"a value that also claims a withhold reason",
			{ exclusionReason: "quality_gate_failed" },
		],
		["a missing evidence basis", { evidenceBasis: undefined }],
		["a missing measurement class", { measurementClass: undefined }],
		["an unknown evidence basis", { evidenceBasis: "vibes" }],
		["quality above 1", { quality: 1.2 }],
		["negative coverage", { coverage: -0.1 }],
		["confidence above 1", { confidence: 2 }],
		["a window that ends before it starts", { windowStartUs: 5, windowEndUs: 4 }],
		["a fractional microsecond", { windowEndUs: 1.5 }],
		["a non-finite value", { value: Number.POSITIVE_INFINITY }],
		["a provenance without an algorithm", { provenance: { ...provenance, algorithm: "x" } }],
		["an unknown exclusion reason", { value: null, exclusionReason: "tired" }],
		["a missing source", { source: undefined }],
		["a missing time", { observedAt: undefined }],
		["a session id without its window", { windowStartUs: undefined, windowEndUs: undefined }],
	])("rejects %s", (_label, over) => {
		expect(validateMetricObservation(observation(over)).ok).toBe(false);
	});

	it("keeps the evidence vocabulary fixed", () => {
		expect(EVIDENCE_BASES).toEqual([
			"direct-observable",
			"behavior-annotated",
			"observer-annotated",
			"self-report-correlated",
			"physiology-correlated",
			"clinical-reference-correlated",
			"exploratory",
		]);
	});
});

describe("legacy observation upgrade", () => {
	const legacy = () => {
		const o: Record<string, unknown> = observation();
		o.evidenceBasis = undefined;
		o.measurementClass = undefined;
		o.source = undefined;
		o.observedAt = undefined;
		return JSON.parse(JSON.stringify(o));
	};
	const timing = { sessionStartUtcMs: 1_700_000_000_000, tzOffsetMinutes: 60 };

	it("fills the new required fields with unknown and dates it from the session", () => {
		const result = upgradeLegacyObservation(legacy(), timing);
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.value.evidenceBasis).toBe("unknown");
			expect(result.value.measurementClass).toBe("unknown");
			expect(result.value.source).toEqual({ kind: "unknown" });
			expect(result.value.observedAt).toEqual({
				startUtcMs: 1_700_000_000_000,
				endUtcMs: 1_700_000_002_000,
				tzOffsetMinutes: 60,
			});
		}
	});

	it("keeps values that are already present, and takes a known source", () => {
		const result = upgradeLegacyObservation(
			{ ...legacy(), measurementClass: "measured" },
			{ ...timing, source: { kind: "eeg" } },
		);
		expect(result.ok && result.value.measurementClass).toBe("measured");
		expect(result.ok && result.value.source.kind).toBe("eeg");
	});

	it("does not invent a withhold reason", () => {
		expect(
			upgradeLegacyObservation({ ...legacy(), value: null }, timing).ok,
		).toBe(false);
	});

	it("does not invent a time", () => {
		expect(upgradeLegacyObservation(legacy()).ok).toBe(false);
		expect(
			upgradeLegacyObservation(legacy(), { sessionStartUtcMs: 1 }).ok,
		).toBe(false);
	});
});
