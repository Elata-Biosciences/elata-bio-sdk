import {
	DevicesError,
	type OpenDeviceOptions,
	createDevicesClient,
	openDevice,
} from "../index";

const P = "elata.devices/1";

type Listener = (event: unknown) => boolean | void;

/** A fake app-sdk device channel the test drives by hand. */
function fakeChannel(answer: "prompt" | "acquiring" | Error = "prompt") {
	let listener: Listener | null = null;
	const opened: unknown[] = [];
	const channel = {
		open: async (params: unknown) => {
			opened.push(params);
			if (answer instanceof Error) throw answer;
			return { state: answer };
		},
		catalog: async () => ({ metrics: [], features: [] }),
		onEvent: (fn: Listener) => {
			listener = fn;
			return () => {
				listener = null;
			};
		},
	};
	return {
		channel: channel as never,
		opened,
		emit: (event: unknown) => {
			const taken = listener ? listener(event) !== false : false;
			const e = event as { event?: string; port?: { close(): void } };
			if (e.event === "devices.opened" && !taken) e.port?.close();
		},
		get listening() {
			return listener !== null;
		},
	};
}

function fakePort() {
	let handler: ((e: { data: unknown }) => void) | null = null;
	return {
		port: {
			addEventListener: (_: string, fn: (e: { data: unknown }) => void) => {
				handler = fn;
			},
			removeEventListener: () => {
				handler = null;
			},
			start: () => undefined,
			close: jest.fn(),
		},
		send: (data: unknown) => handler?.({ data }),
	};
}

const openedEvent = (port: unknown, over: Record<string, unknown> = {}) => ({
	event: "devices.opened",
	data: {
		capability: "headband",
		portId: "p1",
		kitProtocol: { name: "elata.devices", version: 1 },
		t0EpochMs: 1_800_000_000_000,
		tzOffsetMinutes: 60,
		groups: ["headband.eeg"],
		...over,
	},
	port,
});

const stateEvent = (state: string, extra: Record<string, unknown> = {}) => ({
	event: "devices.state",
	data: { capability: "headband", state, ...extra },
});

const bandPower = (seq: number, channel: string) => ({
	proto: P,
	type: "metric",
	seq,
	tMs: seq * 1000,
	metricId: "eeg.alpha_relative_power",
	metricVersion: 1,
	channel,
	windowMs: 2000,
	value: 0.3,
	quality: 0.9,
	coverage: 1,
	evidence: { status: "unvalidated", claimLevel: "no-claim" },
});

describe("openDevice", () => {
	afterEach(() => jest.useRealTimers());

	it("asks devices.open with the capability, groups and intent", async () => {
		const host = fakeChannel();
		const devices = createDevicesClient(host.channel);
		const handle = await devices.open({
			capability: "headband",
			groups: ["headband.eeg"],
			intent: "monitor",
			durationS: 600,
		});
		expect(host.opened).toEqual([
			{
				capability: "headband",
				groups: ["headband.eeg"],
				intent: "monitor",
				durationS: 600,
			},
		]);
		expect(handle.deviceState).toBe("prompt");
		handle.close();
		expect(host.listening).toBe(false);
	});

	it("needs groups or metrics", async () => {
		const host = fakeChannel();
		await expect(
			openDevice(host.channel, { capability: "headband" }),
		).rejects.toBeInstanceOf(DevicesError);
		expect(host.opened).toHaveLength(0);
	});

	it.each([
		["a capability that is not a device", { capability: "camera", groups: ["camera.face"] }],
		["no capability", { groups: ["headband.eeg"] }],
		["empty groups", { capability: "headband", groups: [] }],
		["empty metrics", { capability: "headband", metrics: [] }],
		["an empty group id", { capability: "headband", groups: [""] }],
		["groups that are not a list", { capability: "headband", groups: "headband.eeg" }],
	])("refuses %s with invalid_argument before asking the host", async (_label, options) => {
		const host = fakeChannel();
		await expect(
			openDevice(host.channel, options as unknown as OpenDeviceOptions),
		).rejects.toMatchObject({ name: "DevicesError", code: "invalid_argument" });
		expect(host.opened).toHaveLength(0);
	});

	it("passes the host's own refusal of the request through", async () => {
		const refusal = Object.assign(new Error("no web bluetooth"), {
			code: "capability_unsupported",
		});
		const host = fakeChannel(refusal);
		await expect(
			openDevice(host.channel, { capability: "headband", groups: ["headband.eeg"] }),
		).rejects.toBe(refusal);
		expect(host.listening).toBe(false);
	});

	it("treats a long acquiring as normal: no timeout, the port arrives when the person clicks Connect", async () => {
		jest.useFakeTimers();
		const host = fakeChannel("acquiring");
		const handle = await openDevice(host.channel, {
			capability: "headband",
			groups: ["headband.eeg"],
		});
		host.emit(stateEvent("acquiring"));
		expect(handle.deviceState).toBe("acquiring");
		let settled = false;
		handle.ready.then(
			() => {
				settled = true;
			},
			() => {
				settled = true;
			},
		);
		jest.advanceTimersByTime(30 * 60 * 1000);
		await Promise.resolve();
		expect(settled).toBe(false);
		expect(handle.deviceState).toBe("acquiring");

		const port = fakePort();
		host.emit(openedEvent(port.port));
		host.emit(stateEvent("running"));
		await expect(handle.ready).resolves.toMatchObject({
			portId: "p1",
			groups: ["headband.eeg"],
		});
		expect(handle.deviceState).toBe("running");
		handle.close();
	});

	it("delivers derived metrics with their channel, and battery, to typed handlers", async () => {
		const host = fakeChannel("acquiring");
		const handle = await openDevice(host.channel, {
			capability: "headband",
			groups: ["headband.eeg"],
		});
		const seen: string[] = [];
		handle.on("metric", (m) => seen.push(`${m.metricId}:${m.channel ?? "-"}`));
		const port = fakePort();
		host.emit(openedEvent(port.port));
		await handle.ready;
		port.send(bandPower(1, "af7"));
		port.send(bandPower(2, "tp_mean"));
		port.send({ ...bandPower(3, "x"), channel: undefined, metricId: "headband.battery" });
		port.send({ proto: P, type: "samples", seq: 4, tMs: 4, data: [1, 2] });
		expect(seen).toEqual([
			"eeg.alpha_relative_power:af7",
			"eeg.alpha_relative_power:tp_mean",
			"headband.battery:-",
		]);
		expect(handle.observedAt(4000, 2000)).toEqual({
			startUtcMs: 1_800_000_002_000,
			endUtcMs: 1_800_000_004_000,
			tzOffsetMinutes: 60,
		});
		handle.close();
		expect(port.port.close).toHaveBeenCalled();
	});

	it("refuses a port that speaks another kit protocol", async () => {
		const host = fakeChannel();
		const handle = await openDevice(host.channel, {
			capability: "headband",
			groups: ["headband.eeg"],
		});
		const port = fakePort();
		host.emit(
			openedEvent(port.port, {
				kitProtocol: { name: "elata.contactless", version: 1 },
			}),
		);
		await expect(handle.ready).rejects.toMatchObject({
			code: "capability_unsupported",
			detail: "kit_protocol",
		});
		expect(port.port.close).toHaveBeenCalled();
		handle.close();
	});

	it("ignores events for another capability", async () => {
		const host = fakeChannel();
		const handle = await openDevice(host.channel, {
			capability: "headband",
			groups: ["headband.eeg"],
		});
		const port = fakePort();
		host.emit(openedEvent(port.port, { capability: "camera" }));
		expect(port.port.close).toHaveBeenCalled();
		expect(handle.port).toBeNull();
		handle.close();
	});

	it("rejects ready with the browser_blocked detail when the browser blocks pairing", async () => {
		const host = fakeChannel();
		const handle = await openDevice(host.channel, {
			capability: "headband",
			groups: ["headband.eeg"],
		});
		host.emit(
			stateEvent("denied", { code: "permission_denied", detail: "browser_blocked" }),
		);
		await expect(handle.ready).rejects.toMatchObject({
			code: "permission_denied",
			detail: "browser_blocked",
		});
		handle.close();
	});

	it.each(["user", "time_limit", "hidden", "spot_done"])(
		"reports a stop with detail %s and closes the port",
		async (detail) => {
			const host = fakeChannel();
			const handle = await openDevice(host.channel, {
				capability: "headband",
				groups: ["headband.eeg"],
			});
			const states: unknown[] = [];
			handle.onDeviceState((s) => states.push(s));
			const port = fakePort();
			host.emit(openedEvent(port.port));
			await handle.ready;
			host.emit(stateEvent("stopped", { detail }));
			expect(states.at(-1)).toEqual({ state: "stopped", detail });
			expect(port.port.close).toHaveBeenCalled();
			expect(handle.port).toBeNull();
			handle.close();
		},
	);

	it("reports the revoked groups and closes the port", async () => {
		const host = fakeChannel();
		const handle = await openDevice(host.channel, {
			capability: "headband",
			groups: ["headband.eeg"],
		});
		const states: unknown[] = [];
		handle.onDeviceState((s) => states.push(s));
		const port = fakePort();
		host.emit(openedEvent(port.port));
		await handle.ready;
		host.emit({
			event: "devices.revoked",
			data: { capability: "headband", groups: ["headband.eeg"] },
		});
		expect(states.at(-1)).toEqual({
			state: "revoked",
			code: "permission_revoked",
			groups: ["headband.eeg"],
		});
		expect(port.port.close).toHaveBeenCalled();
		expect(handle.deviceState).toBe("revoked");
		handle.close();
	});

	it("swaps to the new port when the host opens the capability again", async () => {
		const host = fakeChannel();
		const handle = await openDevice(host.channel, {
			capability: "headband",
			groups: ["headband.eeg"],
		});
		const values: number[] = [];
		handle.on("metric", (m) => values.push(m.seq));
		const first = fakePort();
		host.emit(openedEvent(first.port));
		await handle.ready;
		const second = fakePort();
		host.emit(openedEvent(second.port, { portId: "p2" }));
		expect(first.port.close).toHaveBeenCalled();
		expect(handle.port?.portId).toBe("p2");
		first.send(bandPower(1, "af7"));
		second.send(bandPower(2, "af7"));
		expect(values).toEqual([2]);
		handle.close();
	});
});
