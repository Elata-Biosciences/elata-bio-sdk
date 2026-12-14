import {
	MAX_FEATURE_VALUES,
	MICROPHONE_FEATURE_KINDS,
	PORT_MESSAGE_TYPES,
	parseContactlessMessage,
	seqGap,
} from "../index";

const P = "elata.contactless/1";

/** The part of an observation the parser looks at; the rest rides along. */
const observation = (over: Record<string, unknown> = {}) => ({
	schema: "elata.metric-observation/v1",
	observationId: "o1",
	metricId: "rppg.heart_rate",
	metricVersion: "1",
	value: 62,
	...over,
});

const live = {
	proto: P,
	type: "live",
	seq: 4,
	tMs: 12000,
	heartRate: 62.5,
	hrvRmssd: null,
	respirationRate: 14,
	quality: 0.8,
	confidence: 0.7,
	warmingUp: false,
	readingTier: "stable",
};

describe("parseContactlessMessage", () => {
	it("reads a live message", () => {
		expect(parseContactlessMessage(live)).toEqual(live);
	});

	it("keeps hrvRmssd null until ready", () => {
		expect(parseContactlessMessage(live)).toMatchObject({ hrvRmssd: null });
	});

	it("rejects out-of-range quality and non-finite numbers", () => {
		expect(parseContactlessMessage({ ...live, quality: 1.2 })).toBeNull();
		expect(parseContactlessMessage({ ...live, heartRate: Number.NaN })).toBeNull();
		expect(parseContactlessMessage({ ...live, heartRate: Number.POSITIVE_INFINITY })).toBeNull();
	});

	it("reads a beat and rejects a zero interval", () => {
		const beat = { proto: P, type: "beat", seq: 1, tMs: 800, ibiMs: 812, confidence: 0.9 };
		expect(parseContactlessMessage(beat)).toEqual(beat);
		expect(parseContactlessMessage({ ...beat, ibiMs: 0 })).toBeNull();
	});

	it("reads guidance with a null face box", () => {
		const g = {
			proto: P,
			type: "guidance",
			seq: 2,
			tMs: 500,
			framingCode: "ok",
			motionCode: "still",
			faceBox: null,
			light: { face: 0.6, scene: null },
			stall: false,
		};
		expect(parseContactlessMessage(g)).toEqual(g);
		expect(parseContactlessMessage({ ...g, faceBox: { x: 2, y: 0, w: 1, h: 1 } })).toBeNull();
	});

	it("requires seq and tMs on guidance", () => {
		const g = {
			proto: P,
			type: "guidance",
			seq: 3,
			tMs: 40,
			framingCode: "ok",
			motionCode: "still",
			faceBox: { x: 0.2, y: 0.2, w: 0.5, h: 0.6 },
			light: { face: 0.6, scene: 0.4 },
			stall: false,
		};
		expect(parseContactlessMessage(g)).toEqual(g);
		expect(parseContactlessMessage({ ...g, seq: undefined })).toBeNull();
		expect(parseContactlessMessage({ ...g, tMs: undefined })).toBeNull();
		expect(parseContactlessMessage({ ...g, seq: "3" })).toBeNull();
		expect(parseContactlessMessage({ ...g, seq: 0 })).toBeNull();
		expect(parseContactlessMessage({ ...g, tMs: -1 })).toBeNull();
	});

	it("reads state codes it has never seen", () => {
		const state = {
			proto: P,
			type: "state",
			seq: 1,
			tMs: 0,
			state: "brand_new_state",
		};
		expect(parseContactlessMessage(state)).toEqual(state);
	});

	it("requires seq and tMs on state", () => {
		const state = { proto: P, type: "state", seq: 1, tMs: 0, state: "acquiring" };
		expect(parseContactlessMessage(state)).not.toBeNull();
		expect(parseContactlessMessage({ ...state, seq: undefined })).toBeNull();
		expect(parseContactlessMessage({ ...state, tMs: undefined })).toBeNull();
		expect(parseContactlessMessage({ ...state, seq: 0 })).toBeNull();
		expect(parseContactlessMessage({ ...state, state: "" })).toBeNull();
	});

	it("requires seq and tMs on every message type", () => {
		const base = {
			live,
			beat: { proto: P, type: "beat", seq: 1, tMs: 800, ibiMs: 812, confidence: 0.9 },
			metric: {
				proto: P,
				type: "metric",
				seq: 1,
				tMs: 0,
				metricId: "a.b",
				metricVersion: 1,
				windowMs: 1000,
				value: 1,
				quality: 1,
				coverage: 1,
				evidence: { status: "experimental", claimLevel: "no-claim" },
			},
			features: {
				proto: P,
				type: "features",
				seq: 1,
				tMs: 0,
				kind: "k",
				kindVersion: 1,
				shape: [1],
				data: [0],
			},
			reading: { proto: P, type: "reading", seq: 1, tMs: 0, observation: observation() },
		};
		for (const msg of Object.values(base)) {
			expect(parseContactlessMessage(msg)).not.toBeNull();
			expect(parseContactlessMessage({ ...msg, seq: undefined })).toBeNull();
			expect(parseContactlessMessage({ ...msg, tMs: undefined })).toBeNull();
		}
	});

	it("does not read the retired camera protocol id", () => {
		expect(parseContactlessMessage({ ...live, proto: "elata.camera/1" })).toBeNull();
	});

	it("reads a metric exactly as the design writes it", () => {
		const m = {
			proto: P,
			type: "metric",
			seq: 3,
			metricId: "any.metric.id",
			metricVersion: 2,
			tMs: 9000,
			windowMs: 8000,
			value: 0.5,
			quality: 0.8,
			coverage: 0.95,
			confidence: 0.6,
			evidence: { status: "some-future-status", claimLevel: "no-claim" },
		};
		expect(parseContactlessMessage(m)).toEqual(m);
	});

	it("reads an excluded metric: null value with a reason and no confidence", () => {
		const m = {
			proto: P,
			type: "metric",
			seq: 4,
			metricId: "a.b",
			metricVersion: 1,
			tMs: 9000,
			windowMs: 8000,
			value: null,
			exclusionReason: "a-reason-from-the-future",
			quality: 0,
			coverage: 0.1,
			evidence: { status: "unvalidated", claimLevel: "no-claim" },
		};
		const out = parseContactlessMessage(m);
		expect(out).toEqual(m);
		expect(out).not.toHaveProperty("confidence");
	});

	it("drops a metric whose required fields are missing or invalid", () => {
		const m = {
			proto: P,
			type: "metric",
			seq: 1,
			metricId: "a.b",
			metricVersion: 1,
			tMs: 0,
			windowMs: 1000,
			value: 1,
			quality: 1,
			coverage: 1,
			evidence: { status: "experimental", claimLevel: "no-claim" },
		};
		expect(parseContactlessMessage(m)).not.toBeNull();
		expect(parseContactlessMessage({ ...m, evidence: undefined })).toBeNull();
		expect(parseContactlessMessage({ ...m, evidence: { status: 5 } })).toBeNull();
		expect(parseContactlessMessage({ ...m, metricId: undefined })).toBeNull();
		expect(parseContactlessMessage({ ...m, metricVersion: 0 })).toBeNull();
		expect(parseContactlessMessage({ ...m, windowMs: undefined })).toBeNull();
		expect(parseContactlessMessage({ ...m, quality: 2 })).toBeNull();
		expect(parseContactlessMessage({ ...m, coverage: undefined })).toBeNull();
		expect(parseContactlessMessage({ ...m, value: { x: 1 } })).toBeNull();
	});

	it("keeps a metric's channel and drops a metric whose channel is malformed", () => {
		const m = {
			proto: P,
			type: "metric",
			seq: 1,
			metricId: "a.b",
			metricVersion: 1,
			channel: "left",
			tMs: 0,
			windowMs: 1000,
			value: 1,
			quality: 1,
			coverage: 1,
			evidence: { status: "experimental", claimLevel: "no-claim" },
		};
		expect(parseContactlessMessage(m)).toEqual(m);
		expect(parseContactlessMessage({ ...m, channel: "" })).toBeNull();
		expect(parseContactlessMessage({ ...m, channel: 7 })).toBeNull();
		expect(parseContactlessMessage({ ...m, channel: "x".repeat(33) })).toBeNull();
	});

	it("reads features exactly as the design writes them, nulls included", () => {
		const f = {
			proto: P,
			type: "features",
			seq: 7,
			kind: "hands.landmarks",
			kindVersion: 1,
			tMs: 2500,
			shape: [2, 3],
			data: [1, 0.5, -2, null, null, null],
		};
		expect(parseContactlessMessage(f)).toEqual(f);
	});

	it("requires data.length to equal the product of shape", () => {
		const f = {
			proto: P,
			type: "features",
			seq: 1,
			tMs: 10,
			kind: "k",
			kindVersion: 1,
			shape: [2, 2],
			data: [1, 2, 3, 4],
		};
		expect(parseContactlessMessage(f)).not.toBeNull();
		expect(parseContactlessMessage({ ...f, data: [1, 2, 3] })).toBeNull();
		expect(parseContactlessMessage({ ...f, data: [1, 2, 3, 4, 5] })).toBeNull();
		expect(parseContactlessMessage({ ...f, shape: [] })).toBeNull();
		expect(parseContactlessMessage({ ...f, shape: [4, 0] })).toBeNull();
		expect(parseContactlessMessage({ ...f, shape: [1.5, 2] })).toBeNull();
		expect(parseContactlessMessage({ ...f, shape: undefined })).toBeNull();
		expect(parseContactlessMessage({ ...f, kindVersion: undefined })).toBeNull();
	});

	it("keeps features plain: finite numbers or null, and bounded", () => {
		const f = {
			proto: P,
			type: "features",
			seq: 1,
			tMs: 10,
			kind: "k",
			kindVersion: 1,
			shape: [2],
			data: [0, 1.5],
		};
		expect(parseContactlessMessage({ ...f, data: [1, "2"] })).toBeNull();
		expect(parseContactlessMessage({ ...f, data: [1, Number.NaN] })).toBeNull();
		expect(parseContactlessMessage({ ...f, data: new Float32Array(2) })).toBeNull();
		const big = { ...f, shape: [MAX_FEATURE_VALUES + 1] };
		expect(
			parseContactlessMessage({ ...big, data: new Array(MAX_FEATURE_VALUES + 1).fill(0) }),
		).toBeNull();
		const max = { ...f, shape: [MAX_FEATURE_VALUES] };
		expect(
			parseContactlessMessage({ ...max, data: new Array(MAX_FEATURE_VALUES).fill(0) }),
		).not.toBeNull();
	});

	it("does not alias the host's data or shape arrays", () => {
		const data = [1, 2];
		const shape = [2];
		const out = parseContactlessMessage({
			proto: P,
			type: "features",
			seq: 1,
			tMs: 0,
			kind: "k",
			kindVersion: 1,
			shape,
			data,
		});
		data.push(3);
		shape.push(9);
		expect(out).toMatchObject({ data: [1, 2], shape: [2] });
	});

	it("reads a reading and hands over its observation", () => {
		const r = { proto: P, type: "reading", seq: 9, tMs: 30000, observation: observation() };
		expect(parseContactlessMessage(r)).toEqual(r);
		expect(parseContactlessMessage({ proto: P, type: "reading", seq: 9, tMs: 0 })).toBeNull();
	});

	it("reads a withheld observation, whose value is null", () => {
		const r = {
			proto: P,
			type: "reading",
			seq: 2,
			tMs: 10,
			observation: observation({ value: null, exclusionReason: "low_quality" }),
		};
		expect(parseContactlessMessage(r)).toEqual(r);
	});

	it.each([
		["another schema", { schema: "elata.other/v1" }],
		["a missing metric id", { metricId: undefined }],
		["an empty observation id", { observationId: "" }],
		["a missing metric version", { metricVersion: undefined }],
		["a string value", { value: "62" }],
		["a missing value", { value: undefined }],
		["a non-finite value", { value: Number.NaN }],
	])("drops a reading with %s", (_label, over) => {
		const bad = { ...observation(), ...over };
		expect(
			parseContactlessMessage({ proto: P, type: "reading", seq: 1, tMs: 0, observation: bad }),
		).toBeNull();
		for (const observation of ["x", {}, null, []]) {
			expect(
				parseContactlessMessage({ proto: P, type: "reading", seq: 1, tMs: 0, observation }),
			).toBeNull();
		}
	});

	it("reads only plain data as a reading observation", () => {
		const base = { proto: P, type: "reading", seq: 1, tMs: 0 };
		const ok = [
			observation({ extra: { a: [1, "b", null, { c: false }] } }),
			Object.assign(Object.create(null), observation()),
		];
		for (const o of ok) {
			expect(parseContactlessMessage({ ...base, observation: o })).not.toBeNull();
		}
		class Boxed {
			x = 1;
		}
		let deep: unknown = 1;
		for (let i = 0; i < 20; i++) deep = [deep];
		const cyclic: Record<string, unknown> = {};
		cyclic.self = cyclic;
		const bad = [
			Number.NaN,
			Number.POSITIVE_INFINITY,
			() => 1,
			Symbol("s"),
			BigInt(1),
			new Boxed(),
			new Date(0),
			new Map(),
			new Uint8Array(4),
			new ArrayBuffer(8),
			deep,
			cyclic,
		];
		for (const x of bad) {
			expect(
				parseContactlessMessage({ ...base, observation: observation({ extra: x }) }),
			).toBeNull();
		}
		expect(
			parseContactlessMessage({ ...base, observation: observation({ raw: new Float32Array(3) }) }),
		).toBeNull();
	});

	it("ignores unknown message types, other protocols and non-objects", () => {
		expect(parseContactlessMessage({ proto: P, type: "from_the_future", seq: 1 })).toBeNull();
		expect(parseContactlessMessage({ proto: "other/1", type: "live" })).toBeNull();
		expect(parseContactlessMessage(null)).toBeNull();
		expect(parseContactlessMessage("live")).toBeNull();
		expect(parseContactlessMessage([live])).toBeNull();
		expect(parseContactlessMessage(new ArrayBuffer(8))).toBeNull();
	});

	it("drops unknown extra fields", () => {
		const out = parseContactlessMessage({ ...live, newField: { nested: true } });
		expect(out).not.toHaveProperty("newField");
	});

	it("never throws on hostile input", () => {
		for (const junk of [undefined, 0, Symbol.for("x"), () => 1, { proto: P }, { proto: P, type: {} }]) {
			expect(() => parseContactlessMessage(junk)).not.toThrow();
		}
	});
});

describe("per-port message types", () => {
	const guidance = {
		proto: P,
		type: "guidance",
		seq: 1,
		tMs: 5,
		framingCode: "ok",
		motionCode: "still",
		faceBox: null,
		light: { face: null, scene: null },
		stall: false,
	};
	const beat = { proto: P, type: "beat", seq: 2, tMs: 6, ibiMs: 800, confidence: 1 };
	const state = { proto: P, type: "state", seq: 3, tMs: 7, state: "acquiring" };
	const metric = {
		proto: P,
		type: "metric",
		seq: 4,
		tMs: 8,
		metricId: "a.b",
		metricVersion: 1,
		windowMs: 1000,
		value: 1,
		quality: 1,
		coverage: 1,
		evidence: { status: "experimental", claimLevel: "no-claim" },
	};
	const features = (kind: string) => ({
		proto: P,
		type: "features",
		seq: 5,
		tMs: 9,
		kind,
		kindVersion: 1,
		shape: [2],
		data: [0.1, 0.9],
	});

	it("lists the types each port carries", () => {
		expect([...PORT_MESSAGE_TYPES.camera]).toEqual([
			"state",
			"guidance",
			"live",
			"beat",
			"metric",
			"features",
			"reading",
		]);
		expect([...PORT_MESSAGE_TYPES.microphone]).toEqual([
			"state",
			"metric",
			"features",
			"reading",
		]);
	});

	it("reads every camera type on the camera port", () => {
		for (const msg of [state, guidance, live, beat, metric, features("k")]) {
			expect(parseContactlessMessage(msg, "camera")).not.toBeNull();
		}
	});

	it("ignores guidance, live and beat on the microphone port, without an error", () => {
		for (const msg of [guidance, live, beat]) {
			expect(parseContactlessMessage(msg, "microphone")).toBeNull();
			expect(parseContactlessMessage(msg)).not.toBeNull();
		}
		expect(parseContactlessMessage(state, "microphone")).not.toBeNull();
		expect(parseContactlessMessage(metric, "microphone")).not.toBeNull();
	});

	it("keeps only the event feature kind on the microphone port", () => {
		expect([...MICROPHONE_FEATURE_KINDS]).toEqual(["audio.event_topk"]);
		expect(
			parseContactlessMessage(features("audio.event_topk"), "microphone"),
		).not.toBeNull();
		expect(
			parseContactlessMessage(features("audio.spectrum"), "microphone"),
		).toBeNull();
		expect(parseContactlessMessage(features("audio.spectrum"), "camera")).not.toBeNull();
	});

	it("never reads binary or sample-like payloads on any port", () => {
		const reading = { proto: P, type: "reading", seq: 1, tMs: 0 };
		for (const port of ["camera", "microphone"] as const) {
			const bad = [
				{ ...features("audio.event_topk"), data: new Float32Array(2) },
				{ ...features("audio.event_topk"), data: new Uint8Array([1, 2]) },
				{ ...features("audio.event_topk"), data: ["a", "b"] },
				{ ...metric, value: new ArrayBuffer(8) },
				{ ...metric, value: { samples: [1, 2, 3] } },
				{ ...reading, observation: new ArrayBuffer(8) },
				{ ...reading, observation: new Float32Array(4) },
				{ ...reading, observation: { samples: new Float32Array(3) } },
				{ ...reading, observation: new DataView(new ArrayBuffer(2)) },
				{ ...reading, observation: [new Uint8Array([1])] },
			];
			for (const msg of bad) {
				expect(parseContactlessMessage(msg, port)).toBeNull();
			}
		}
	});
});

describe("seqGap", () => {
	it("counts skipped messages", () => {
		expect(seqGap(3, 4)).toBe(0);
		expect(seqGap(3, 7)).toBe(3);
		expect(seqGap(7, 3)).toBe(0);
	});
});
