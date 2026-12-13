import { parseContactlessMessage } from "../../parse";
import {
	MAX_BEATS_PER_WINDOW,
	createPortSender,
	engineWindowFromMetrics,
	handPortToFrame,
	messagesFromEngineWindow,
} from "../index";
import type { EngineWindowOutput } from "../index";

const window = (over: Partial<EngineWindowOutput> = {}): EngineWindowOutput => ({
	bpm: 62,
	rmssdMs: 41.5,
	respirationRate: 14,
	quality: 0.8,
	confidence: 0.7,
	warmingUp: false,
	tier: 3,
	...over,
});

describe("messagesFromEngineWindow", () => {
	it("sends heart rate and HRV as live, not as metric", () => {
		const [live, ...rest] = messagesFromEngineWindow(window());
		expect(live).toEqual({
			type: "live",
			heartRate: 62,
			hrvRmssd: 41.5,
			respirationRate: 14,
			quality: 0.8,
			confidence: 0.7,
			warmingUp: false,
			readingTier: "3",
		});
		expect(rest).toEqual([]);
	});

	it("keeps rmssd in milliseconds, not rounded to a display value", () => {
		const [live] = messagesFromEngineWindow(window({ rmssdMs: 12.34 }));
		expect(live).toMatchObject({ hrvRmssd: 12.34 });
	});

	it("reports warm-up with null values", () => {
		const [live] = messagesFromEngineWindow(
			window({ bpm: null, rmssdMs: null, respirationRate: null, tier: null, warmingUp: true }),
		);
		expect(live).toMatchObject({
			heartRate: null,
			hrvRmssd: null,
			respirationRate: null,
			warmingUp: true,
			readingTier: "none",
		});
	});

	it("clamps quality and confidence into 0..1 and treats non-numbers as 0", () => {
		const [live] = messagesFromEngineWindow(
			window({ quality: 3, confidence: Number.NaN }),
		);
		expect(live).toMatchObject({ quality: 1, confidence: 0 });
	});

	it("sends a beat for each plausible new interval, with the window's confidence", () => {
		const out = messagesFromEngineWindow(
			window({ ibisMs: [812.4, 100, 3000, Number.NaN, 790] }),
		);
		expect(out.slice(1)).toEqual([
			{ type: "beat", ibiMs: 812, confidence: 0.7 },
			{ type: "beat", ibiMs: 790, confidence: 0.7 },
		]);
	});

	it("caps the beats of one window", () => {
		const out = messagesFromEngineWindow(
			window({ ibisMs: Array.from({ length: 100 }, () => 800) }),
		);
		expect(out.length).toBe(1 + MAX_BEATS_PER_WINDOW);
	});
});

describe("engineWindowFromMetrics", () => {
	it("prefers the pulse-checked reading over bpm", () => {
		const w = engineWindowFromMetrics({
			reading: { bpm: 64, tier: 4 },
			bpm: 70,
			confidence: 0.6,
			signal_quality: 0.9,
			hrv_rmssd: 38,
			respiration_rate: 13,
		});
		expect(w).toEqual({
			bpm: 64,
			rmssdMs: 38,
			respirationRate: 13,
			quality: 0.9,
			confidence: 0.6,
			warmingUp: false,
			tier: 4,
		});
	});

	it("is warming up while there is no rate and carries given intervals", () => {
		const w = engineWindowFromMetrics(
			{ bpm: null, confidence: 0.1, signal_quality: 0.2 },
			[800],
		);
		expect(w).toMatchObject({ bpm: null, warmingUp: true, ibisMs: [800] });
	});
});

describe("createPortSender", () => {
	const setup = (capability: "camera" | "microphone" = "camera") => {
		const posted: unknown[] = [];
		let now = 5_000;
		const sender = createPortSender({
			sink: { postMessage: (m) => posted.push(m) },
			capability,
			clock: () => now,
		});
		return {
			posted,
			sender,
			advance: (ms: number) => {
				now += ms;
			},
		};
	};

	it("stamps proto, seq from 1 and tMs from the moment the port opened", () => {
		const { sender, posted, advance } = setup();
		const [live] = messagesFromEngineWindow(window());
		advance(250);
		expect(sender.send(live)).toBe(true);
		advance(250);
		expect(sender.send(live)).toBe(true);
		expect(posted).toMatchObject([
			{ proto: "elata.contactless/1", type: "live", seq: 1, tMs: 250 },
			{ proto: "elata.contactless/1", type: "live", seq: 2, tMs: 500 },
		]);
		expect(sender.lastSeq).toBe(2);
		for (const m of posted) expect(parseContactlessMessage(m, "camera")).not.toBeNull();
	});

	it("never lets tMs go back", () => {
		const { sender, posted, advance } = setup();
		const [live] = messagesFromEngineWindow(window());
		advance(100);
		sender.send(live);
		advance(-50);
		sender.send(live);
		expect((posted[1] as { tMs: number }).tMs).toBe(100);
	});

	it("posts nothing for a type that does not belong on the port", () => {
		const { sender, posted } = setup("microphone");
		const [live] = messagesFromEngineWindow(window());
		expect(sender.send(live)).toBe(false);
		expect(posted).toEqual([]);
		expect(sender.lastSeq).toBe(0);
	});

	it("posts nothing for a message that is not plain, valid data, and spends no seq", () => {
		const { sender, posted } = setup();
		const bad = {
			type: "features",
			kind: "k",
			kindVersion: 1,
			shape: [2],
			data: [new Float32Array(2) as unknown as number, 1],
		} as never;
		expect(sender.send(bad)).toBe(false);
		const [live] = messagesFromEngineWindow(window());
		sender.send(live);
		expect(posted).toHaveLength(1);
		expect((posted[0] as { seq: number }).seq).toBe(1);
	});

	it("drops fields the protocol does not name", () => {
		const { sender, posted } = setup();
		const [live] = messagesFromEngineWindow(window());
		sender.send({ ...live, frame: "pixels" } as never);
		expect(posted[0]).not.toHaveProperty("frame");
	});
});

describe("handPortToFrame", () => {
	const port = {} as MessagePort;

	it("posts the handshake with the port transferred to the named origin", () => {
		const calls: unknown[][] = [];
		handPortToFrame(
			{ postMessage: (...args) => calls.push(args) },
			port,
			{ targetOrigin: "https://app.example" },
		);
		expect(calls).toEqual([
			[{ type: "elata.contactless:port" }, "https://app.example", [port]],
		]);
	});

	it.each(["*", "", "null", "https://app.example/path", "app.example", "https://app.example/"])(
		"refuses targetOrigin %j",
		(targetOrigin) => {
			const calls: unknown[] = [];
			expect(() =>
				handPortToFrame({ postMessage: () => calls.push(1) }, port, { targetOrigin }),
			).toThrow(TypeError);
			expect(calls).toEqual([]);
		},
	);

	it("needs targetOrigin", () => {
		expect(() =>
			handPortToFrame({ postMessage: () => undefined }, port, {} as never),
		).toThrow(TypeError);
	});
});
