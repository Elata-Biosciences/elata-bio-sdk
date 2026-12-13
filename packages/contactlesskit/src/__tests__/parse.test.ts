import { parseCameraMessage, seqGap, MAX_FEATURE_VALUES } from "../index";

const P = "elata.camera/1";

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

describe("parseCameraMessage", () => {
	it("reads a live message", () => {
		expect(parseCameraMessage(live)).toEqual(live);
	});

	it("keeps hrvRmssd null until ready", () => {
		expect(parseCameraMessage(live)).toMatchObject({ hrvRmssd: null });
	});

	it("rejects out-of-range quality and non-finite numbers", () => {
		expect(parseCameraMessage({ ...live, quality: 1.2 })).toBeNull();
		expect(parseCameraMessage({ ...live, heartRate: Number.NaN })).toBeNull();
		expect(parseCameraMessage({ ...live, heartRate: Number.POSITIVE_INFINITY })).toBeNull();
	});

	it("reads a beat and rejects a zero interval", () => {
		const beat = { proto: P, type: "beat", seq: 1, tMs: 800, ibiMs: 812, confidence: 0.9 };
		expect(parseCameraMessage(beat)).toEqual(beat);
		expect(parseCameraMessage({ ...beat, ibiMs: 0 })).toBeNull();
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
		expect(parseCameraMessage(g)).toEqual(g);
		expect(parseCameraMessage({ ...g, faceBox: { x: 2, y: 0, w: 1, h: 1 } })).toBeNull();
	});

	it("reads guidance with no seq or tMs, as the design table lists it", () => {
		const g = {
			proto: P,
			type: "guidance",
			framingCode: "ok",
			motionCode: "still",
			faceBox: { x: 0.2, y: 0.2, w: 0.5, h: 0.6 },
			light: { face: 0.6, scene: 0.4 },
			stall: false,
		};
		expect(parseCameraMessage(g)).toEqual(g);
		expect(parseCameraMessage({ ...g, seq: 3, tMs: 40 })).toMatchObject({
			seq: 3,
			tMs: 40,
		});
		expect(parseCameraMessage({ ...g, seq: "3" })).toBeNull();
	});

	it("reads state codes it has never seen", () => {
		expect(parseCameraMessage({ proto: P, type: "state", state: "brand_new_state" })).toEqual({
			proto: P,
			type: "state",
			state: "brand_new_state",
		});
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
		expect(parseCameraMessage(m)).toEqual(m);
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
		const out = parseCameraMessage(m);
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
		expect(parseCameraMessage(m)).not.toBeNull();
		expect(parseCameraMessage({ ...m, evidence: undefined })).toBeNull();
		expect(parseCameraMessage({ ...m, evidence: { status: 5 } })).toBeNull();
		expect(parseCameraMessage({ ...m, metricId: undefined })).toBeNull();
		expect(parseCameraMessage({ ...m, metricVersion: 0 })).toBeNull();
		expect(parseCameraMessage({ ...m, windowMs: undefined })).toBeNull();
		expect(parseCameraMessage({ ...m, quality: 2 })).toBeNull();
		expect(parseCameraMessage({ ...m, coverage: undefined })).toBeNull();
		expect(parseCameraMessage({ ...m, value: { x: 1 } })).toBeNull();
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
		expect(parseCameraMessage(f)).toEqual(f);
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
		expect(parseCameraMessage(f)).not.toBeNull();
		expect(parseCameraMessage({ ...f, data: [1, 2, 3] })).toBeNull();
		expect(parseCameraMessage({ ...f, data: [1, 2, 3, 4, 5] })).toBeNull();
		expect(parseCameraMessage({ ...f, shape: [] })).toBeNull();
		expect(parseCameraMessage({ ...f, shape: [4, 0] })).toBeNull();
		expect(parseCameraMessage({ ...f, shape: [1.5, 2] })).toBeNull();
		expect(parseCameraMessage({ ...f, shape: undefined })).toBeNull();
		expect(parseCameraMessage({ ...f, kindVersion: undefined })).toBeNull();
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
		expect(parseCameraMessage({ ...f, data: [1, "2"] })).toBeNull();
		expect(parseCameraMessage({ ...f, data: [1, Number.NaN] })).toBeNull();
		expect(parseCameraMessage({ ...f, data: new Float32Array(2) })).toBeNull();
		const big = { ...f, shape: [MAX_FEATURE_VALUES + 1] };
		expect(
			parseCameraMessage({ ...big, data: new Array(MAX_FEATURE_VALUES + 1).fill(0) }),
		).toBeNull();
		const max = { ...f, shape: [MAX_FEATURE_VALUES] };
		expect(
			parseCameraMessage({ ...max, data: new Array(MAX_FEATURE_VALUES).fill(0) }),
		).not.toBeNull();
	});

	it("does not alias the host's data or shape arrays", () => {
		const data = [1, 2];
		const shape = [2];
		const out = parseCameraMessage({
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

	it("reads a reading and keeps the observation untyped", () => {
		const r = { proto: P, type: "reading", seq: 9, tMs: 30000, observation: { anything: [1] } };
		expect(parseCameraMessage(r)).toEqual(r);
		expect(parseCameraMessage({ proto: P, type: "reading", seq: 9, tMs: 0 })).toBeNull();
	});

	it("ignores unknown message types, other protocols and non-objects", () => {
		expect(parseCameraMessage({ proto: P, type: "from_the_future", seq: 1 })).toBeNull();
		expect(parseCameraMessage({ proto: "other/1", type: "live" })).toBeNull();
		expect(parseCameraMessage(null)).toBeNull();
		expect(parseCameraMessage("live")).toBeNull();
		expect(parseCameraMessage([live])).toBeNull();
		expect(parseCameraMessage(new ArrayBuffer(8))).toBeNull();
	});

	it("drops unknown extra fields", () => {
		const out = parseCameraMessage({ ...live, newField: { nested: true } });
		expect(out).not.toHaveProperty("newField");
	});

	it("never throws on hostile input", () => {
		for (const junk of [undefined, 0, Symbol.for("x"), () => 1, { proto: P }, { proto: P, type: {} }]) {
			expect(() => parseCameraMessage(junk)).not.toThrow();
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
