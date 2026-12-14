import { MAX_METRIC_STRING_LENGTH } from "@elata-biosciences/contactlesskit/core";
import {
	DEVICES_MESSAGE_TYPES,
	DEVICES_PROTOCOL,
	parseDevicesMessage,
	subscribeDevicesPort,
} from "../index";

const P = "elata.devices/1";

const metric = {
	proto: P,
	type: "metric",
	seq: 3,
	tMs: 4000,
	metricId: "eeg.alpha_relative_power",
	metricVersion: 1,
	channel: "af7",
	windowMs: 2000,
	value: 0.31,
	quality: 0.9,
	coverage: 1,
	evidence: { status: "unvalidated", claimLevel: "no-claim" },
};

const reading = {
	proto: P,
	type: "reading",
	seq: 9,
	tMs: 60000,
	observation: {
		schema: "elata.metric-observation/v1",
		observationId: "o1",
		metricId: "eeg.alpha_peak_frequency",
		metricVersion: "1",
		value: 10.2,
		channel: "tp_mean",
	},
};

describe("parseDevicesMessage", () => {
	it("speaks elata.devices/1 with state, metric and reading only", () => {
		expect(DEVICES_PROTOCOL).toBe(P);
		expect([...DEVICES_MESSAGE_TYPES]).toEqual(["state", "metric", "reading"]);
	});

	it("reads a band-power metric with its channel", () => {
		expect(parseDevicesMessage(metric)).toEqual(metric);
	});

	it("reads battery and signal quality as plain metrics", () => {
		const battery = { ...metric, metricId: "headband.battery", value: 80 };
		delete (battery as Partial<typeof metric>).channel;
		expect(parseDevicesMessage(battery)).toEqual(battery);
	});

	it("reads a state and a reading", () => {
		const state = { proto: P, type: "state", seq: 1, tMs: 0, state: "reconnecting" };
		expect(parseDevicesMessage(state)).toEqual(state);
		expect(parseDevicesMessage(reading)).toEqual(reading);
	});

	it.each([
		["another protocol", { ...metric, proto: "elata.contactless/1" }],
		["a message without seq", { ...metric, seq: undefined }],
		["a message without tMs", { ...metric, tMs: undefined }],
		["a metric without evidence", { ...metric, evidence: undefined }],
		["a metric with an empty channel", { ...metric, channel: "" }],
		["a metric whose value is a sample list", { ...metric, value: [1, 2, 3] }],
		["a metric whose value is binary", { ...metric, value: new Float32Array(4) }],
		[
			"a reading whose observation holds binary",
			{
				...reading,
				observation: { ...reading.observation, extra: new Uint8Array(2) },
			},
		],
		["a garbage frame", "hello"],
		["null", null],
	])("drops %s", (_label, frame) => {
		expect(parseDevicesMessage(frame)).toBeNull();
	});

	it.each(["samples", "features", "waveform", "live", "beat", "guidance"])(
		"ignores a %s message: no raw or stream type reaches the app",
		(type) => {
			expect(
				parseDevicesMessage({
					proto: P,
					type,
					seq: 1,
					tMs: 0,
					data: [0.1, 0.2],
					shape: [2],
				}),
			).toBeNull();
		},
	);

	it("reads a short label as a value and drops an oversized string", () => {
		expect(MAX_METRIC_STRING_LENGTH).toBe(256);
		const longest = "x".repeat(MAX_METRIC_STRING_LENGTH);
		expect(parseDevicesMessage({ ...metric, value: "low" })).toEqual({ ...metric, value: "low" });
		expect(parseDevicesMessage({ ...metric, value: true })).toEqual({ ...metric, value: true });
		expect(parseDevicesMessage({ ...metric, value: longest })).toEqual({ ...metric, value: longest });
		expect(parseDevicesMessage({ ...metric, value: `${longest}x` })).toBeNull();
		expect(parseDevicesMessage({ ...metric, value: "x".repeat(1024 * 1024) })).toBeNull();
	});

	it("drops unknown extra fields", () => {
		expect(parseDevicesMessage({ ...metric, rawEeg: [1, 2] })).toEqual(metric);
	});
});

describe("subscribeDevicesPort", () => {
	it("delivers typed messages, skips what it cannot read and survives a throwing handler", () => {
		let listener: ((e: { data: unknown }) => void) | null = null;
		const port = {
			addEventListener: (_: string, fn: (e: { data: unknown }) => void) => {
				listener = fn;
			},
			removeEventListener: () => {
				listener = null;
			},
			start: jest.fn(),
		};
		const seen: string[] = [];
		const stop = subscribeDevicesPort(port, {
			metric: (m) => {
				seen.push(m.metricId);
				throw new Error("app bug");
			},
			state: (s) => seen.push(s.state),
		});
		expect(port.start).toHaveBeenCalled();
		const send = (data: unknown) =>
			(listener as unknown as (e: { data: unknown }) => void)({ data });
		send(metric);
		send({ proto: P, type: "samples", seq: 4, tMs: 1 });
		send({ proto: P, type: "state", seq: 5, tMs: 2, state: "running" });
		send({ ...metric, seq: 6 });
		expect(seen).toEqual([
			"eeg.alpha_relative_power",
			"running",
			"eeg.alpha_relative_power",
		]);
		stop();
		expect(listener).toBeNull();
	});
});
