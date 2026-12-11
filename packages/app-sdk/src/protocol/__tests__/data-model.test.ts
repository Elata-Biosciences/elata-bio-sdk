/**
 * The data model: storage classes 0, 1, 2
 * and public; audio as class 0; observation source, time and the day; app
 * reports labelled and kept out of scores; comparability groups and source
 * priority; the reserved wearable scope.
 */
import {
	DATA_CLASSES,
	DATA_CLASS_INFO,
	RAW_SIGNAL_MODALITIES,
	RECORD_DATA_CLASSES,
	RESERVED_SCOPES,
	comparabilityGroupOf,
	dataClassOfModality,
	isAppReported,
	isDataClass,
	isRecordDataClass,
	localDayOf,
	observationDay,
	publicDataIssues,
	selectScoreInputs,
	sourceMethodOf,
	validateManifest,
	validateMetricObservation,
	validateRecordPut,
	validateScoreInput,
} from "../index";
import type { MetricObservationV1, ScoreInputV1 } from "../index";

const provenance = {
	schema: "elata.provenance/v1",
	engine: "ts",
	algorithm: "hr@1",
	configId: "default",
	packageVersion: "0.0.0",
	inputStreamIds: ["s1"],
	computedAtEpochMs: 1_700_000_000_000,
};

let n = 0;
function obs(over: Record<string, unknown> = {}): MetricObservationV1 {
	n += 1;
	const o = {
		schema: "elata.metric-observation/v1",
		observationId: `o${n}`,
		metricId: "cardio.heart_rate",
		metricVersion: "1.0.0",
		value: 60,
		unit: "bpm",
		quality: 0.9,
		coverage: 1,
		evidenceBasis: "direct-observable",
		measurementClass: "measured",
		source: { kind: "camera" },
		observedAt: {
			startUtcMs: Date.UTC(2026, 10, 16, 12),
			endUtcMs: Date.UTC(2026, 10, 16, 12, 1),
			tzOffsetMinutes: 0,
		},
		provenance,
		...over,
	};
	const checked = validateMetricObservation(o);
	if (!checked.ok) throw new Error(checked.issues.join("; "));
	return checked.value;
}

describe("storage classes", () => {
	it("are 0, 1, 2 and public, and nothing else", () => {
		expect(Object.values(DATA_CLASSES)).toEqual([0, 1, 2, "public"]);
		expect(Object.keys(DATA_CLASS_INFO).sort()).toEqual(
			["0", "1", "2", "public"].sort(),
		);
		for (const retired of [3, 4, "external", "aggregate"])
			expect(isDataClass(retired)).toBe(false);
	});

	it("only public data lives on the server in plaintext", () => {
		expect(DATA_CLASS_INFO.public.home).toBe("server-plaintext");
		expect(DATA_CLASS_INFO[0].home).toBe("device");
		expect(DATA_CLASS_INFO[1].home).toBe("device+encrypted-sync");
		expect(DATA_CLASS_INFO[2].home).toBe("device+encrypted-sync");
	});

	it("lets apps store records in 1, 2 and public, never raw signal", () => {
		expect([...RECORD_DATA_CLASSES]).toEqual([1, 2, "public"]);
		expect(isRecordDataClass(0)).toBe(false);
		expect(
			validateRecordPut({ collection: "board", id: "a", dataClass: "public", data: 1 })
				.ok,
		).toBe(true);
		expect(
			validateRecordPut({ collection: "board", id: "a", dataClass: 3, data: 1 }).ok,
		).toBe(false);
	});

	it("treats microphone audio as raw signal, with camera, EEG and PPG", () => {
		expect(RAW_SIGNAL_MODALITIES).toContain("microphone");
		for (const m of RAW_SIGNAL_MODALITIES) expect(dataClassOfModality(m)).toBe(0);
	});
});

describe("public data", () => {
	it("accepts leaderboards and multiplayer state", () => {
		expect(publicDataIssues({ name: "p1", points: 120, rank: 2 })).toEqual([]);
		expect(
			publicDataIssues({ players: [{ x: 1, y: 2, alpha: 0.5, delta: 16 }] }),
		).toEqual([]);
	});

	it("refuses observations at any depth", () => {
		expect(publicDataIssues(obs())).not.toEqual([]);
		expect(publicDataIssues({ rows: [{ wrapped: obs() }] })).not.toEqual([]);
		expect(
			publicDataIssues({ schema: "elata.metric-observation/v2" }),
		).not.toEqual([]);
	});

	it.each([
		{ heartRate: 61 },
		{ heart_rate: 61 },
		{ "Heart-Rate": 61 },
		{ player: { hrv: 40 } },
		{ scores: [{ rmssd: 40 }] },
		{ stress: 0.3 },
		{ mood: "calm" },
		{ elataScore: 71 },
		{ readiness: 80 },
		{ spo2: 97 },
	])("refuses metric-shaped data %j", (data) => {
		expect(publicDataIssues(data)).not.toEqual([]);
	});

	it("is a manifest-declared class", () => {
		expect(
			validateManifest({
				schema: "elata.app-manifest/v1",
				protocol: { versions: [1] },
				scopes: ["records"],
				collections: [{ name: "leaderboard", dataClass: "public", merge: "lww" }],
			}).ok,
		).toBe(true);
	});
});

describe("observation source", () => {
	it.each([
		["a wearable without its provider", { source: { kind: "wearable" } }],
		["a provider on a camera reading", { source: { kind: "camera", provider: "oura" } }],
		["an app report without its app", { source: { kind: "app-reported" } }],
		["an app id on a sensor reading", { source: { kind: "eeg", appId: "app1" } }],
		["a device id that is not opaque", { source: { kind: "eeg", deviceId: "AA:BB CC" } }],
		["an unknown source field", { source: { kind: "eeg", owner: "0xabc" } }],
		["an unknown source kind", { source: { kind: "vibes" } }],
		["a time zone beyond 14 hours", { observedAt: { startUtcMs: 0, endUtcMs: 0, tzOffsetMinutes: 900 } }],
		["a fractional offset", { observedAt: { startUtcMs: 0, endUtcMs: 0, tzOffsetMinutes: 30.5 } }],
		["a time that ends before it starts", { observedAt: { startUtcMs: 2, endUtcMs: 1, tzOffsetMinutes: 0 } }],
		["a daily value from a camera", { dailyValue: { providerDate: "2026-11-16" } }],
		[
			"an impossible provider date",
			{
				source: { kind: "wearable", provider: "oura" },
				dailyValue: { providerDate: "2026-02-30" },
			},
		],
	])("rejects %s", (_label, over) => {
		expect(() => obs(over)).toThrow();
	});

	it("labels app reports", () => {
		const reported = obs({ source: { kind: "app-reported", appId: "app_1" } });
		expect(isAppReported(reported)).toBe(true);
		expect(isAppReported(obs())).toBe(false);
	});

	it("accepts a wearable daily summary with no session", () => {
		const daily = obs({
			metricId: "cardio.resting_heart_rate",
			source: { kind: "wearable", provider: "oura", deviceModel: "Oura Ring Gen3" },
			dailyValue: { providerDate: "2026-11-15" },
		});
		expect(daily.sessionId).toBeUndefined();
	});
});

describe("the day", () => {
	it("is the local day at the offset in effect at the reading", () => {
		const t = Date.UTC(2026, 10, 16, 3, 30); // 03:30 UTC
		expect(localDayOf(t, 0)).toBe("2026-11-16");
		expect(localDayOf(t, -300)).toBe("2026-11-15"); // 22:30 the evening before in New York
		expect(localDayOf(t, 540)).toBe("2026-11-16"); // 12:30 in Tokyo
		expect(localDayOf(Date.UTC(2026, 10, 16, 20), 330)).toBe("2026-11-17"); // 01:30 in India
	});

	it("files a reading by when it started, not when it ended", () => {
		const late = obs({
			observedAt: {
				startUtcMs: Date.UTC(2026, 10, 16, 23, 50),
				endUtcMs: Date.UTC(2026, 10, 17, 0, 20),
				tzOffsetMinutes: 0,
			},
		});
		expect(observationDay(late)).toBe("2026-11-16");
	});

	it("keeps a wearable's own date for daily values", () => {
		const daily = obs({
			source: { kind: "wearable", provider: "garmin" },
			observedAt: {
				startUtcMs: Date.UTC(2026, 10, 16, 5),
				endUtcMs: Date.UTC(2026, 10, 16, 5),
				tzOffsetMinutes: 0,
			},
			dailyValue: { providerDate: "2026-11-15" },
		});
		expect(observationDay(daily)).toBe("2026-11-15");
	});
});

describe("comparability groups", () => {
	it("separates methods, and wearable providers, for the same metric", () => {
		const camera = obs();
		const oura = obs({ source: { kind: "wearable", provider: "oura" } });
		const garmin = obs({ source: { kind: "wearable", provider: "garmin" } });
		const groups = new Set([camera, oura, garmin].map(comparabilityGroupOf));
		expect(groups.size).toBe(3);
		expect(comparabilityGroupOf(camera)).toBe("cardio.heart_rate|camera");
		expect(sourceMethodOf(oura.source)).toBe("wearable:oura");
	});

	it("puts readings of one metric by one method in one group, whatever the device", () => {
		const a = obs({ source: { kind: "camera", deviceId: "dev_a" } });
		const b = obs({ source: { kind: "camera", deviceId: "dev_b", deviceModel: "Pixel 8" } });
		expect(comparabilityGroupOf(a)).toBe(comparabilityGroupOf(b));
	});
});

describe("score inputs", () => {
	const input: ScoreInputV1 = {
		metricId: "cardio.heart_rate",
		sourcePriority: ["wearable:oura", "camera"],
	};
	const camera = obs();
	const oura = obs({ source: { kind: "wearable", provider: "oura" } });
	const app = obs({ source: { kind: "app-reported", appId: "app_1" } });
	const legacy = obs({ source: { kind: "unknown" } });

	it("takes the first method in priority order that has values, and never mixes", () => {
		const picked = selectScoreInputs([camera, oura], input);
		expect(picked.group).toBe("cardio.heart_rate|wearable:oura");
		expect(picked.observations).toEqual([oura]);
		expect(selectScoreInputs([camera], input).observations).toEqual([camera]);
	});

	it("skips withheld values and other metrics", () => {
		const withheld = obs({
			source: { kind: "wearable", provider: "oura" },
			value: null,
			exclusionReason: "quality_gate_failed",
		});
		const other = obs({ metricId: "cardio.hrv_rmssd", source: { kind: "wearable", provider: "oura" } });
		const picked = selectScoreInputs([withheld, other, camera], input);
		expect(picked.observations).toEqual([camera]);
	});

	it("never uses an app report unless the input lists that app with a capped weight", () => {
		expect(selectScoreInputs([app], input)).toMatchObject({
			group: null,
			observations: [],
			appReported: [],
			maxAppReportedWeight: 0,
		});
		const listing: ScoreInputV1 = {
			...input,
			appReported: { appIds: ["app_1"], maxWeight: 0.2 },
		};
		expect(selectScoreInputs([app], listing)).toMatchObject({
			appReported: [app],
			maxAppReportedWeight: 0.2,
		});
		const other = obs({ source: { kind: "app-reported", appId: "app_2" } });
		expect(selectScoreInputs([other], listing).appReported).toEqual([]);
	});

	it("never uses legacy values of unknown source", () => {
		expect(
			selectScoreInputs([legacy], { metricId: "cardio.heart_rate", sourcePriority: ["camera"] })
				.observations,
		).toEqual([]);
	});

	it.each([
		["no methods", { metricId: "m", sourcePriority: [] }],
		["an app report as a method", { metricId: "m", sourcePriority: ["app-reported:app_1"] }],
		["a bare wearable", { metricId: "m", sourcePriority: ["wearable"] }],
		["an unknown source", { metricId: "m", sourcePriority: ["unknown"] }],
		["a repeated method", { metricId: "m", sourcePriority: ["camera", "camera"] }],
		["full weight for app reports", { metricId: "m", sourcePriority: ["camera"], appReported: { appIds: ["a"], maxWeight: 1 } }],
		["app reports from no app", { metricId: "m", sourcePriority: ["camera"], appReported: { appIds: [], maxWeight: 0.1 } }],
	])("rejects a definition with %s", (_label, def) => {
		expect(validateScoreInput(def).ok).toBe(false);
	});

	it("accepts a definition with methods and capped app reports", () => {
		expect(
			validateScoreInput({
				metricId: "m",
				sourcePriority: ["wearable:oura", "camera", "self-report"],
				appReported: { appIds: ["app_1"], maxWeight: 0.25 },
			}).ok,
		).toBe(true);
	});
});

describe("reserved scopes", () => {
	it("reserves wearables.read so a manifest cannot ask for it yet", () => {
		expect(RESERVED_SCOPES).toContain("wearables.read");
		const result = validateManifest({
			schema: "elata.app-manifest/v1",
			protocol: { versions: [1] },
			scopes: ["wearables.read"],
			collections: [],
		});
		expect(result.ok).toBe(false);
		expect(!result.ok && result.issues.join()).toMatch(/reserved/);
	});
});
