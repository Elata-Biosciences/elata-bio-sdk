import {
	RESERVED_SCOPES,
	SENSOR_CAPABILITIES,
	SENSOR_SCOPES,
	SENSOR_LIMITS,
	SOURCE_KINDS,
	sensorScope,
	validateManifest as validateManifestWith,
	validateMetricObservation,
	validateOpResult,
} from "../index";

/** The platform host serves no sensor yet, so a test that uses one enables them. */
const validateManifest = (value: unknown) =>
	validateManifestWith(value, { enableReserved: SENSOR_SCOPES });

const camera = {
	capability: "camera",
	groups: ["camera.heart", "camera.face_behaviour"],
	features: ["face.blendshapes"],
	purpose: "Show your heart rate while you breathe.",
};

const manifest = (over: Record<string, unknown> = {}) => ({
	schema: "elata.app-manifest/v1",
	protocol: { versions: [1] },
	scopes: ["camera.read"],
	collections: [],
	sensors: [camera],
	...over,
});

describe("sensor scopes", () => {
	it("has one `<capability>.read` scope for each sensor capability", () => {
		expect(SENSOR_CAPABILITIES.map(sensorScope)).toEqual([
			"camera.read",
			"microphone.read",
			"interaction.read",
			"headband.read",
			"body-sensor.read",
		]);
	});

	it("reserves the five sensor scopes until a host serves them", () => {
		for (const scope of SENSOR_SCOPES) expect(RESERVED_SCOPES).toContain(scope);
		const result = validateManifestWith(manifest());
		expect(result.ok).toBe(false);
		expect(!result.ok && result.issues.join()).toMatch(
			/camera\.read is reserved/,
		);
		expect(
			validateManifestWith(manifest(), { enableReserved: ["camera.read"] }).ok,
		).toBe(true);
	});

	it("enabling one reserved scope does not enable the others", () => {
		const result = validateManifestWith(
			manifest({ scopes: ["camera.read", "microphone.read"] }),
			{ enableReserved: ["camera.read"] },
		);
		expect(result.ok).toBe(false);
		expect(!result.ok && result.issues.join()).toMatch(
			/microphone\.read is reserved/,
		);
	});

	it("accepts a manifest that declares a sensor with its scope", () => {
		expect(validateManifest(manifest()).ok).toBe(true);
	});

	it("accepts every sensor capability at once", () => {
		const sensors = SENSOR_CAPABILITIES.map((capability) => ({
			capability,
			groups: [`${capability}.main`],
			purpose: "Test.",
		}));
		expect(
			validateManifest(
				manifest({ scopes: SENSOR_CAPABILITIES.map(sensorScope), sensors }),
			).ok,
		).toBe(true);
	});

	it("takes group names the host defines, with no list in the protocol", () => {
		const groups = ["camera.some_future_group", "combined", "x.y.z"];
		expect(
			validateManifest(
				manifest({ sensors: [{ ...camera, groups, features: undefined }] }),
			).ok,
		).toBe(true);
	});

	it.each([
		["a sensor without its scope", { scopes: [] }],
		["a sensor scope without a sensor", { sensors: undefined }],
		["a scope for a different sensor", { scopes: ["microphone.read"] }],
		[
			"an unknown capability",
			{ sensors: [{ ...camera, capability: "eeg" }] },
		],
		[
			"a repeated sensor",
			{ sensors: [camera, camera] },
		],
		["no groups", { sensors: [{ ...camera, groups: [] }] }],
		["a bad group name", { sensors: [{ ...camera, groups: ["Camera Heart"] }] }],
		[
			"a repeated group",
			{ sensors: [{ ...camera, groups: ["a.b", "a.b"] }] },
		],
		[
			"too many groups",
			{
				sensors: [
					{
						...camera,
						groups: Array.from(
							{ length: SENSOR_LIMITS.maxGroups + 1 },
							(_, i) => `g.n${i}`,
						),
					},
				],
			},
		],
		["a bad feature kind", { sensors: [{ ...camera, features: ["Face"] }] }],
		["no purpose", { sensors: [{ ...camera, purpose: " " }] }],
		[
			"a long purpose",
			{
				sensors: [
					{ ...camera, purpose: "x".repeat(SENSOR_LIMITS.maxPurposeLength + 1) },
				],
			},
		],
		["an unknown sensor field", { sensors: [{ ...camera, extra: 1 }] }],
		["sensors that are not a list", { sensors: "camera" }],
	])("rejects %s", (_label, over) => {
		expect(validateManifest(manifest(over as Record<string, unknown>)).ok).toBe(
			false,
		);
	});
});

describe("hello result from a newer host", () => {
	const hello = (over: Record<string, unknown> = {}) => ({
		v: 1,
		scopes: ["records", "camera.read"],
		collections: [],
		sync: { state: "off" },
		sensors: [camera],
		...over,
	});

	it("passes the granted scopes and sensors through", () => {
		const r = validateOpResult("hello", hello());
		expect(r).toMatchObject({ ok: true });
		if (r.ok) {
			expect(r.value.scopes).toEqual(["records", "camera.read"]);
			expect(r.value.sensors).toEqual([camera]);
		}
	});

	it("drops a scope it does not know instead of failing the hello", () => {
		const r = validateOpResult(
			"hello",
			hello({ scopes: ["records", "gaze.read", "camera.read", 7] }),
		);
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.value.scopes).toEqual(["records", "camera.read"]);
	});

	it("drops a sensor it does not know and the fields it does not know", () => {
		const r = validateOpResult(
			"hello",
			hello({
				sensors: [
					{ ...camera, extra: 1 },
					{ ...camera, capability: "eeg-cap" },
					"junk",
				],
			}),
		);
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.value.sensors).toEqual([camera]);
	});

	it("still fails a hello that is not shaped like one", () => {
		expect(validateOpResult("hello", hello({ scopes: "records" })).ok).toBe(
			false,
		);
		expect(validateOpResult("hello", hello({ sensors: "camera" })).ok).toBe(
			false,
		);
		expect(validateOpResult("hello", hello({ sync: null })).ok).toBe(false);
	});

	it("has no sensors when the host grants none", () => {
		const { sensors: _drop, ...rest } = hello();
		const r = validateOpResult("hello", rest);
		expect(r.ok).toBe(true);
		if (r.ok) expect(r.value.sensors).toBeUndefined();
	});
});

describe("interaction readings", () => {
	it("lists interaction as a source kind", () => {
		expect(SOURCE_KINDS).toContain("interaction");
	});

	it("accepts an observation whose source is a task", () => {
		const base = {
			schema: "elata.metric-observation/v1",
			observationId: "o1",
			metricId: "task.reaction_time",
			metricVersion: "1",
			source: { kind: "interaction" },
			observedAt: { startUtcMs: 1, endUtcMs: 2, tzOffsetMinutes: 0 },
			unit: "ms",
			value: 250,
			quality: 1,
			coverage: 1,
			evidenceBasis: "exploratory",
			measurementClass: "measured",
			provenance: {
				schema: "elata.provenance/v1",
				engine: "ts",
				algorithm: "task@1",
				configId: "c",
				packageVersion: "0.0.0",
				inputStreamIds: [],
				computedAtEpochMs: 3,
			},
		};
		expect(validateMetricObservation(base).ok).toBe(true);
	});
});
