import {
	ContactlessError,
	loadCatalog,
	observedAtFor,
	openContactless,
} from "../index";

const P = "elata.contactless/1";

type Listener = (event: unknown) => boolean | void;

/**
 * Delivers one event the way the app-sdk fan-out does: every listener sees it,
 * a listener returning false declines it, and a port every listener declined
 * is closed by the channel.
 */
function deliver(listeners: readonly Listener[], event: unknown): void {
	const taken = listeners.map((fn) => fn(event) !== false);
	const e = event as { event?: string; port?: { close(): void } };
	if (e.event === "devices.opened" && !taken.some(Boolean)) e.port?.close();
}

/** A fake app-sdk device channel the test drives by hand. */
function fakeChannel(answer: "prompt" | "acquiring" | Error = "prompt") {
	let listener: Listener | null = null;
	let everRegistered: Listener | null = null;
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
			everRegistered = fn;
			return () => {
				listener = null;
			};
		},
	};
	return {
		channel: channel as never,
		opened,
		emit: (event: unknown) => {
			if (listener) deliver([listener], event);
		},
		/**
		 * Delivers to the listener even after it unsubscribed, the way a fan-out
		 * that already copied its listener list does when an earlier listener
		 * closes the session in the same turn.
		 */
		emitToStale: (event: unknown) => {
			if (everRegistered) deliver([everRegistered], event);
		},
		get listening() {
			return listener !== null;
		},
		get listener() {
			return listener;
		},
	};
}

/** A fake channel with several listeners, like the app-sdk fan-out. */
function sharedChannel() {
	const listeners = new Set<Listener>();
	const channel = {
		open: async () => ({ state: "prompt" }),
		catalog: async () => ({ metrics: [], features: [] }),
		onEvent: (fn: Listener) => {
			listeners.add(fn);
			return () => {
				listeners.delete(fn);
			};
		},
	};
	return {
		channel: channel as never,
		emit: (event: unknown) => deliver([...listeners], event),
		/** An app's own listener next to the kit sessions. */
		listen: (fn: Listener) => channel.onEvent(fn),
	};
}

/** A MessagePort stand-in: the test sends frames, the client listens. */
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
		get attached() {
			return handler !== null;
		},
	};
}

const openedEvent = (port: unknown, over: Record<string, unknown> = {}) => ({
	event: "devices.opened",
	data: {
		capability: "camera",
		portId: "p1",
		kitProtocol: { name: "elata.contactless", version: 1 },
		t0EpochMs: 1_800_000_000_000,
		tzOffsetMinutes: -300,
		...over,
	},
	port,
});

const stateEvent = (state: string, extra: Record<string, unknown> = {}) => ({
	event: "devices.state",
	data: { capability: "camera", state, ...extra },
});

const live = (seq: number) => ({
	proto: P,
	type: "live",
	seq,
	tMs: seq * 250,
	heartRate: 62,
	hrvRmssd: null,
	respirationRate: null,
	quality: 0.8,
	confidence: 0.7,
	warmingUp: false,
	readingTier: "3",
});

describe("openContactless", () => {
	it("asks for the capability and its metrics and reports the immediate state", async () => {
		const host = fakeChannel("acquiring");
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: ["rppg.heart_rate"],
		});
		expect(host.opened).toEqual([
			{ capability: "camera", metrics: ["rppg.heart_rate"] },
		]);
		expect(session.deviceState).toBe("acquiring");
		expect(session.port).toBeNull();
		session.close();
	});

	it("delivers port messages to handlers once the port arrives", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		const seen: number[] = [];
		session.on("live", (m) => seen.push(m.seq));
		const port = fakePort();
		host.emit(stateEvent("running"));
		host.emit(openedEvent(port.port));
		await expect(session.ready).resolves.toMatchObject({ portId: "p1" });
		expect(session.deviceState).toBe("running");
		port.send(live(1));
		port.send(live(2));
		port.send({ ...live(3), proto: "other/1" });
		expect(seen).toEqual([1, 2]);
		session.close();
	});

	it("ignores a message type that does not belong on the microphone port", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "microphone",
			metrics: [],
		});
		const seen: string[] = [];
		session.on("state", (m) => seen.push(m.type));
		const port = fakePort();
		host.emit(openedEvent(port.port, { capability: "microphone" }));
		port.send(live(1));
		port.send({ proto: P, type: "state", seq: 2, tMs: 0, state: "running" });
		expect(seen).toEqual(["state"]);
		session.close();
	});

	it("keeps events for other capabilities out", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		const port = fakePort();
		host.emit(openedEvent(port.port, { capability: "microphone" }));
		expect(session.port).toBeNull();
		expect(port.attached).toBe(false);
		session.close();
	});

	it("rejects ready when the person denies, with the host's code and detail", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		const states: string[] = [];
		session.onDeviceState((s) => states.push(s.state));
		host.emit(
			stateEvent("denied", {
				code: "permission_denied",
				detail: "prompt_timeout",
			}),
		);
		await expect(session.ready).rejects.toMatchObject({
			code: "permission_denied",
			detail: "prompt_timeout",
		});
		expect(states).toEqual(["denied"]);
		session.close();
	});

	it("rejects ready with device_unavailable and its in_use detail", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		host.emit(
			stateEvent("unavailable", {
				code: "device_unavailable",
				detail: "in_use",
			}),
		);
		await expect(session.ready).rejects.toMatchObject({
			code: "device_unavailable",
			detail: "in_use",
		});
		session.close();
	});

	it("closes the port and rejects ready when the grant is revoked", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		const port = fakePort();
		host.emit(openedEvent(port.port));
		await session.ready;
		host.emit({ event: "devices.revoked", data: { capability: "camera" } });
		expect(port.port.close).toHaveBeenCalled();
		expect(session.port).toBeNull();
		expect(session.deviceState).toBe("revoked");
		session.close();
	});

	it("states the granted groups on the port and the switched-off groups on revocation", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			groups: ["camera.heart", "camera.expression"],
		});
		const states: unknown[] = [];
		session.onDeviceState((s) => states.push(s));
		const port = fakePort();
		host.emit(openedEvent(port.port, { groups: ["camera.heart"] }));
		await expect(session.ready).resolves.toMatchObject({
			groups: ["camera.heart"],
		});
		host.emit({
			event: "devices.revoked",
			data: { capability: "camera", groups: ["camera.heart"] },
		});
		expect(states.at(-1)).toEqual({
			state: "revoked",
			code: "permission_revoked",
			groups: ["camera.heart"],
		});
		session.close();
	});

	it("swaps the port when the host opens the capability again", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		const seen: number[] = [];
		session.on("live", (m) => seen.push(m.seq));
		const first = fakePort();
		const second = fakePort();
		host.emit(openedEvent(first.port));
		host.emit(openedEvent(second.port, { portId: "p2" }));
		expect(first.port.close).toHaveBeenCalled();
		expect(session.port?.portId).toBe("p2");
		first.send(live(1));
		second.send(live(1));
		expect(seen).toEqual([1]);
		session.close();
	});

	it("closes a port whose kit protocol it cannot read", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		const port = fakePort();
		host.emit(
			openedEvent(port.port, {
				kitProtocol: { name: "elata.contactless", version: 2 },
			}),
		);
		expect(port.port.close).toHaveBeenCalled();
		expect(port.attached).toBe(false);
		await expect(session.ready).rejects.toMatchObject({
			code: "capability_unsupported",
			detail: "kit_protocol",
		});
		session.close();
	});

	it("survives handlers that throw", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		const seen: number[] = [];
		session.on("live", () => {
			throw new Error("app bug");
		});
		session.on("live", (m) => seen.push(m.seq));
		const port = fakePort();
		host.emit(openedEvent(port.port));
		port.send(live(1));
		port.send(live(2));
		expect(seen).toEqual([1, 2]);
		session.close();
	});

	it("stops listening on close and closes the port", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		const port = fakePort();
		host.emit(openedEvent(port.port));
		session.close();
		expect(host.listening).toBe(false);
		expect(port.port.close).toHaveBeenCalled();
		expect(port.attached).toBe(false);
		session.close();
	});

	it("closes a port that arrives after the session closed", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		session.close();
		const late = fakePort();
		host.emitToStale(openedEvent(late.port));
		expect(late.port.close).toHaveBeenCalledTimes(1);
		expect(late.attached).toBe(false);
	});

	it("closes a port that arrives after the host said denied, unavailable, stopped or revoked", async () => {
		for (const terminal of ["denied", "unavailable", "stopped"]) {
			const host = fakeChannel();
			const session = await openContactless(host.channel, {
				capability: "camera",
				metrics: [],
			});
			host.emit(stateEvent(terminal));
			const late = fakePort();
			host.emit(openedEvent(late.port));
			expect(late.port.close).toHaveBeenCalledTimes(1);
			expect(session.port).toBeNull();
			session.close();
		}
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		host.emit({ event: "devices.revoked", data: { capability: "camera" } });
		const late = fakePort();
		host.emit(openedEvent(late.port));
		expect(late.port.close).toHaveBeenCalledTimes(1);
		expect(session.port).toBeNull();
		session.close();
	});

	it("opens again after a refusal once the host starts a new request", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		host.emit({ event: "devices.revoked", data: { capability: "camera" } });
		host.emit(stateEvent("acquiring"));
		const next = fakePort();
		host.emit(openedEvent(next.port, { portId: "p2" }));
		expect(next.port.close).not.toHaveBeenCalled();
		expect(session.port?.portId).toBe("p2");
		session.close();
	});

	it("closes a port opened for a capability no session of this channel is live for", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		const other = fakePort();
		host.emit(openedEvent(other.port, { capability: "microphone" }));
		expect(other.port.close).toHaveBeenCalledTimes(1);
		session.close();
	});

	it("leaves a port to the live session of its capability", async () => {
		const host = sharedChannel();
		const camera = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		const mic = await openContactless(host.channel, {
			capability: "microphone",
			metrics: [],
		});
		const micPort = fakePort();
		host.emit(openedEvent(micPort.port, { capability: "microphone" }));
		expect(micPort.port.close).not.toHaveBeenCalled();
		expect(mic.port?.portId).toBe("p1");
		camera.close();
		mic.close();
	});

	it("closes a late camera port when only a microphone session is still live", async () => {
		const host = sharedChannel();
		const camera = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		const mic = await openContactless(host.channel, {
			capability: "microphone",
			metrics: [],
		});
		camera.close();
		const late = fakePort();
		host.emit(openedEvent(late.port, { capability: "camera" }));
		expect(late.port.close).toHaveBeenCalledTimes(1);
		expect(late.attached).toBe(false);
		expect(mic.port).toBeNull();
		mic.close();
	});

	it("leaves a port of another capability to the app listener that reads it", async () => {
		const host = sharedChannel();
		const mic = await openContactless(host.channel, {
			capability: "microphone",
			metrics: [],
		});
		const attached: string[] = [];
		host.listen((e) => {
			const ev = e as { event: string; data: { capability: string } };
			if (ev.event === "devices.opened" && ev.data.capability === "eeg")
				attached.push(ev.data.capability);
		});
		const eeg = fakePort();
		host.emit(openedEvent(eeg.port, { capability: "eeg" }));
		expect(attached).toEqual(["eeg"]);
		expect(eeg.port.close).not.toHaveBeenCalled();
		mic.close();
	});

	it("leaves a camera port to an app listener when only a microphone session exists", async () => {
		const host = sharedChannel();
		const mic = await openContactless(host.channel, {
			capability: "microphone",
			metrics: [],
		});
		host.listen(() => undefined);
		const cam = fakePort();
		host.emit(openedEvent(cam.port, { capability: "camera" }));
		expect(cam.port.close).not.toHaveBeenCalled();
		expect(mic.port).toBeNull();
		mic.close();
	});

	it("never closes a port itself when it is not the owner", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		const result = (
			host.listener as unknown as (e: unknown) => boolean | void
		)(openedEvent(fakePort().port, { capability: "microphone" }));
		expect(result).toBe(false);
		session.close();
	});

	it("rejects ready with disposed when closed before the port arrives, without an unhandled rejection", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		session.close();
		await expect(session.ready).rejects.toBeInstanceOf(ContactlessError);
		await expect(session.ready).rejects.toMatchObject({ code: "disposed" });
	});

	it("passes the host's refusal of the request itself through and stops listening", async () => {
		const refusal = Object.assign(new Error("no"), { code: "scope_denied" });
		const host = fakeChannel(refusal);
		await expect(
			openContactless(host.channel, { capability: "camera", metrics: [] }),
		).rejects.toBe(refusal);
		expect(host.listening).toBe(false);
	});

	it("computes observedAt from the port's clock", async () => {
		const host = fakeChannel();
		const session = await openContactless(host.channel, {
			capability: "camera",
			metrics: [],
		});
		expect(session.observedAt(1000, 500)).toBeNull();
		host.emit(openedEvent(fakePort().port));
		expect(session.observedAt(30_000, 10_000)).toEqual({
			startUtcMs: 1_800_000_020_000,
			endUtcMs: 1_800_000_030_000,
			tzOffsetMinutes: -300,
		});
		session.close();
	});
});

describe("observedAtFor", () => {
	it("is null without the clock fields or with a bad window", () => {
		expect(observedAtFor({}, 1000)).toBeNull();
		expect(observedAtFor({ t0EpochMs: 1 }, 1000)).toBeNull();
		expect(
			observedAtFor({ t0EpochMs: 1, tzOffsetMinutes: 0 }, 1000, -1),
		).toBeNull();
		expect(
			observedAtFor({ t0EpochMs: 1, tzOffsetMinutes: 0 }, Number.NaN),
		).toBeNull();
	});
});

describe("loadCatalog", () => {
	const metric = (id: string, capability: string) => ({
		id,
		version: 1,
		capability,
		unit: null,
		group: "g",
	});
	const pages = [
		{
			metrics: [metric("a.one", "camera")],
			features: [],
			nextCursor: "c2",
		},
		{
			metrics: [metric("b.two", "microphone"), { bad: true }],
			features: [],
		},
	];

	it("reads every page and skips entries it cannot read", async () => {
		const calls: unknown[] = [];
		const channel = {
			catalog: async (params: { cursor?: string }) => {
				calls.push(params);
				return params.cursor ? pages[1] : pages[0];
			},
		} as never;
		const all = await loadCatalog(channel);
		expect(all.metrics.map((m) => m.id)).toEqual(["a.one", "b.two"]);
		expect(calls).toEqual([{ limit: 500 }, { limit: 500, cursor: "c2" }]);
	});

	it("keeps one capability's entries", async () => {
		const channel = {
			catalog: async (params: { cursor?: string }) =>
				params.cursor ? pages[1] : pages[0],
		} as never;
		const mic = await loadCatalog(channel, { capability: "microphone" });
		expect(mic.metrics.map((m) => m.id)).toEqual(["b.two"]);
	});

	it("clamps the page size", async () => {
		const calls: unknown[] = [];
		const channel = {
			catalog: async (params: unknown) => {
				calls.push(params);
				return { metrics: [], features: [] };
			},
		} as never;
		await loadCatalog(channel, { pageSize: 99999 });
		expect(calls).toEqual([{ limit: 500 }]);
	});

	it("rejects a page that is not a catalog page", async () => {
		const channel = { catalog: async () => "nope" } as never;
		await expect(loadCatalog(channel)).rejects.toMatchObject({
			code: "invalid_message",
		});
	});

	it("rejects a repeated cursor and a catalog that never ends", async () => {
		const loop = {
			catalog: async () => ({ metrics: [], features: [], nextCursor: "same" }),
		} as never;
		await expect(loadCatalog(loop)).rejects.toMatchObject({
			code: "invalid_message",
		});
		let n = 0;
		const endless = {
			catalog: async () => ({
				metrics: [],
				features: [],
				nextCursor: `c${n++}`,
			}),
		} as never;
		await expect(loadCatalog(endless, { maxPages: 3 })).rejects.toMatchObject({
			code: "invalid_message",
		});
		expect(n).toBe(3);
	});

	it("passes the host's error through", async () => {
		const error = Object.assign(new Error("x"), { code: "capability_unsupported" });
		const channel = {
			catalog: async () => {
				throw error;
			},
		} as never;
		await expect(loadCatalog(channel)).rejects.toBe(error);
	});
});
