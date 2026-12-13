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

	it("reads state codes it has never seen", () => {
		expect(parseCameraMessage({ proto: P, type: "state", state: "brand_new_state" })).toEqual({
			proto: P,
			type: "state",
			state: "brand_new_state",
		});
	});

	it("reads a metric with evidence and passes unknown evidence values through", () => {
		const m = {
			proto: P,
			type: "metric",
			seq: 3,
			tMs: 900,
			id: "any.metric.id",
			version: 2,
			value: 0.5,
			evidence: { status: "some-future-status", claimLevel: "no-claim" },
		};
		expect(parseCameraMessage(m)).toEqual(m);
	});

	it("drops malformed evidence but keeps the metric", () => {
		const out = parseCameraMessage({
			proto: P,
			type: "metric",
			seq: 1,
			tMs: 0,
			id: "a.b",
			value: true,
			evidence: { status: 5 },
		});
		expect(out).toMatchObject({ type: "metric", id: "a.b", value: true });
		expect(out).not.toHaveProperty("evidence");
	});

	it("reads features as plain numbers and enforces the bound", () => {
		const f = { proto: P, type: "features", seq: 1, tMs: 10, kind: "k", kindVersion: 1, values: [0, 1.5, -2] };
		expect(parseCameraMessage(f)).toEqual(f);
		expect(parseCameraMessage({ ...f, values: new Array(MAX_FEATURE_VALUES + 1).fill(0) })).toBeNull();
		expect(parseCameraMessage({ ...f, values: [1, "2"] })).toBeNull();
		expect(parseCameraMessage({ ...f, values: new Float32Array(3) })).toBeNull();
	});

	it("does not alias the host's values array", () => {
		const values = [1, 2];
		const out = parseCameraMessage({ proto: P, type: "features", seq: 1, tMs: 0, kind: "k", values });
		values.push(3);
		expect(out).toMatchObject({ values: [1, 2] });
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
