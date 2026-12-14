import { platformApp } from "../../index";
import {
	DEVICE_LIMITS,
	DEVICE_STATE_DETAILS,
	MAX_BUFFERED_EVENTS,
	PROTOCOL_ERROR_CODES,
	ProtocolError,
	createProtocolClient,
	parseClientRequest,
	parseHostMessage,
	validateOpResult,
} from "../index";
import type { ClientEvent, FrameTransport } from "../index";

const open = (params: Record<string, unknown>, id = "1") =>
	parseClientRequest({ v: 1, id, op: "devices.open", params }, 1);

describe("devices.open request", () => {
	it("accepts a capability with its metric ids", () => {
		const parsed = open({
			capability: "camera",
			metrics: ["rppg.heart_rate", "face.framing"],
		});
		expect(parsed).toMatchObject({
			ok: true,
			request: { op: "devices.open" },
		});
	});

	it("accepts an empty metric list", () => {
		expect(open({ capability: "microphone", metrics: [] }).ok).toBe(true);
	});

	it.each([
		["a missing capability", { metrics: [] }],
		["an uppercase capability", { capability: "Camera", metrics: [] }],
		["a long capability", { capability: `a${"b".repeat(32)}`, metrics: [] }],
		["missing metrics", { capability: "camera" }],
		["metrics that are not a list", { capability: "camera", metrics: "x" }],
		["a bad metric id", { capability: "camera", metrics: ["Not An Id"] }],
		["a repeated metric id", { capability: "camera", metrics: ["a.b", "a.b"] }],
		["an unknown param", { capability: "camera", metrics: [], mode: "x" }],
		["neither metrics nor groups", { capability: "camera", features: ["a.b"] }],
		["a bad group name", { capability: "camera", groups: ["Camera Heart"] }],
		["a repeated group", { capability: "camera", groups: ["a.b", "a.b"] }],
		["a bad intent", { capability: "camera", groups: ["a.b"], intent: "Spot" }],
		["a zero duration", { capability: "camera", groups: ["a.b"], durationS: 0 }],
		[
			"a fractional duration",
			{ capability: "camera", groups: ["a.b"], durationS: 1.5 },
		],
		[
			"a nested hint",
			{ capability: "camera", groups: ["a.b"], hints: { a: { b: 1 } } },
		],
		[
			"too many hints",
			{
				capability: "camera",
				groups: ["a.b"],
				hints: Object.fromEntries(
					Array.from({ length: 9 }, (_, i) => [`h${i}`, i]),
				),
			},
		],
	])("rejects %s", (_label, params) => {
		expect(open(params)).toMatchObject({ ok: false, code: "invalid_message" });
	});

	it("accepts whole groups with no metric list, features, intent, duration and hints", () => {
		const parsed = open({
			capability: "camera",
			groups: ["camera.heart", "camera.face_behaviour"],
			features: ["face.blendshapes"],
			intent: "monitor",
			durationS: 600,
			hints: { lowLight: true, targetFps: 15, note: "desk" },
		});
		expect(parsed.ok).toBe(true);
	});

	it("takes any capability word, so a sensor added later needs no change here", () => {
		expect(open({ capability: "body-sensor", groups: ["body-sensor.reference"] }).ok).toBe(true);
	});

	it("rejects more group names than the limit", () => {
		const groups = Array.from(
			{ length: DEVICE_LIMITS.maxNames + 1 },
			(_, i) => `g.n${i}`,
		);
		expect(open({ capability: "camera", groups }).ok).toBe(false);
	});

	it("rejects more metric ids than the limit", () => {
		const metrics = Array.from(
			{ length: DEVICE_LIMITS.maxMetrics + 1 },
			(_, i) => `m.id_${i}`,
		);
		expect(open({ capability: "camera", metrics }).ok).toBe(false);
	});

	it("needs hello first", () => {
		expect(
			parseClientRequest({
				v: 1,
				id: "9",
				op: "devices.open",
				params: { capability: "camera", metrics: [] },
			}),
		).toMatchObject({ ok: false, id: "9", code: "not_ready" });
	});
});

describe("catalog.list request", () => {
	const list = (params: Record<string, unknown>) =>
		parseClientRequest({ v: 1, id: "1", op: "catalog.list", params }, 1);

	it("accepts no params, a limit, and a cursor", () => {
		expect(list({}).ok).toBe(true);
		expect(list({ limit: 500, cursor: "abc" }).ok).toBe(true);
	});

	it.each([
		["a zero limit", { limit: 0 }],
		["a limit over the maximum", { limit: 501 }],
		["an empty cursor", { cursor: "" }],
		["an unknown param", { since: 1 }],
	])("rejects %s", (_label, params) => {
		expect(list(params)).toMatchObject({ ok: false, code: "invalid_message" });
	});
});

describe("device results", () => {
	it("checks the devices.open answer", () => {
		expect(validateOpResult("devices.open", { state: "prompt" }).ok).toBe(true);
		expect(validateOpResult("devices.open", { state: "acquiring" }).ok).toBe(
			true,
		);
		// `running` is never an immediate answer.
		expect(validateOpResult("devices.open", { state: "running" }).ok).toBe(
			false,
		);
		expect(validateOpResult("devices.open", {}).ok).toBe(false);
	});

	it("checks a catalog page", () => {
		const page = { metrics: [{ id: "a.b" }], features: [] };
		expect(validateOpResult("catalog.list", page).ok).toBe(true);
		expect(
			validateOpResult("catalog.list", { ...page, nextCursor: "c2" }).ok,
		).toBe(true);
		expect(validateOpResult("catalog.list", { metrics: [] }).ok).toBe(false);
		expect(
			validateOpResult("catalog.list", { ...page, nextCursor: "" }).ok,
		).toBe(false);
	});
});

describe("device events", () => {
	const opened = {
		capability: "camera",
		portId: "p1",
		kitProtocol: { name: "elata.contactless", version: 1 },
		t0EpochMs: 1_800_000_000_000,
		tzOffsetMinutes: -300,
	};

	it("parses devices.state, devices.opened and devices.revoked", () => {
		for (const frame of [
			{ event: "devices.state", data: { capability: "camera", state: "prompt" } },
			{
				event: "devices.state",
				data: {
					capability: "camera",
					state: "denied",
					code: "permission_denied",
					detail: "prompt_timeout",
				},
			},
			{ event: "devices.opened", data: opened },
			{ event: "devices.revoked", data: { capability: "camera" } },
		])
			expect(parseHostMessage(frame).ok).toBe(true);
	});

	it("keeps an open state vocabulary and optional clock fields", () => {
		expect(
			parseHostMessage({
				event: "devices.state",
				data: { capability: "camera", state: "calibrating" },
			}).ok,
		).toBe(true);
		const { t0EpochMs, tzOffsetMinutes, ...bare } = opened;
		expect(t0EpochMs).toBeDefined();
		expect(tzOffsetMinutes).toBeDefined();
		expect(parseHostMessage({ event: "devices.opened", data: bare }).ok).toBe(
			true,
		);
	});

	it.each([
		["a state without a capability", { event: "devices.state", data: { state: "prompt" } }],
		["a state with a non-string state", { event: "devices.state", data: { capability: "camera", state: 1 } }],
		["an opened event without a portId", { event: "devices.opened", data: { ...opened, portId: "" } }],
		["an opened event with a bad kit protocol", { event: "devices.opened", data: { ...opened, kitProtocol: { name: "x", version: 0 } } }],
		["an opened event with a fractional t0", { event: "devices.opened", data: { ...opened, t0EpochMs: 1.5 } }],
		["a revoked event without a capability", { event: "devices.revoked", data: {} }],
		["an event the client does not know", { event: "devices.teleport", data: {} }],
	])("drops %s", (_label, frame) => {
		expect(parseHostMessage(frame).ok).toBe(false);
	});

	it("reads the granted groups on devices.opened and the revoked groups on devices.revoked", () => {
		expect(
			parseHostMessage({
				event: "devices.opened",
				data: { ...opened, capability: "headband", groups: ["headband.eeg"] },
			}),
		).toMatchObject({
			ok: true,
			value: { data: { groups: ["headband.eeg"] } },
		});
		expect(
			parseHostMessage({
				event: "devices.revoked",
				data: { capability: "camera", groups: ["camera.expression"] },
			}),
		).toEqual({
			ok: true,
			value: {
				event: "devices.revoked",
				data: { capability: "camera", groups: ["camera.expression"] },
			},
		});
	});

	it.each([
		["not a list", "headband.eeg"],
		["a list with a number", ["headband.eeg", 3]],
		["a list with an empty name", [""]],
		[
			"a list longer than the limit",
			Array.from({ length: DEVICE_LIMITS.maxNames + 1 }, (_, i) => `g.n${i}`),
		],
	])("drops groups that are %s and keeps the event", (_label, groups) => {
		const openedFrame = parseHostMessage({
			event: "devices.opened",
			data: { ...opened, groups },
		});
		expect(openedFrame.ok).toBe(true);
		if (openedFrame.ok && "event" in openedFrame.value)
			expect(openedFrame.value.data).not.toHaveProperty("groups");
		const revoked = parseHostMessage({
			event: "devices.revoked",
			data: { capability: "camera", groups },
		});
		expect(revoked).toEqual({
			ok: true,
			value: { event: "devices.revoked", data: { capability: "camera" } },
		});
	});

	it("keeps the stop, denial and unavailable detail tokens, and one it does not know", () => {
		const details = [
			...DEVICE_STATE_DETAILS.stopped.map((detail) => ["stopped", detail]),
			...DEVICE_STATE_DETAILS.denied.map((detail) => ["denied", detail]),
			...DEVICE_STATE_DETAILS.unavailable.map((detail) => ["unavailable", detail]),
			["stopped", "some_later_reason"],
		];
		expect(DEVICE_STATE_DETAILS.stopped).toEqual([
			"user",
			"time_limit",
			"hidden",
			"spot_done",
		]);
		expect(DEVICE_STATE_DETAILS.denied).toContain("browser_blocked");
		for (const [state, detail] of details)
			expect(
				parseHostMessage({
					event: "devices.state",
					data: { capability: "headband", state, detail },
				}),
			).toMatchObject({ ok: true, value: { data: { state, detail } } });
	});

	it("reads the new error codes and a detail token", () => {
		for (const code of [
			"permission_denied",
			"permission_revoked",
			"device_unavailable",
			"capability_unsupported",
		])
			expect(PROTOCOL_ERROR_CODES).toContain(code);
		expect(
			parseHostMessage({
				id: "1",
				ok: false,
				error: { code: "permission_denied", detail: "prompt_timeout" },
			}).ok,
		).toBe(true);
		// A detail that is not a token is dropped; the response is kept.
		expect(
			parseHostMessage({
				id: "1",
				ok: false,
				error: { code: "permission_denied", detail: 5 },
			}),
		).toEqual({
			ok: true,
			value: { id: "1", ok: false, error: { code: "permission_denied" } },
		});
	});
});

type Listener = (frame: unknown, ports?: readonly MessagePort[]) => void;

const fakePort = () => {
	const closed = { value: false };
	const port = {
		close: () => {
			closed.value = true;
		},
	} as unknown as MessagePort;
	return { port, closed };
};

function scripted(answer: (frame: { id: string; op: string }) => unknown) {
	let listener: Listener | null = null;
	const transport: FrameTransport = {
		send: (frame) => {
			const reply = answer(frame as { id: string; op: string });
			if (reply !== undefined) queueMicrotask(() => listener?.(reply));
		},
		receive: (fn) => {
			listener = fn;
		},
		close: () => undefined,
	};
	return {
		transport,
		/** The host sends a frame, with ports, to the app. */
		push: (frame: unknown, ports?: readonly MessagePort[]) =>
			listener?.(frame, ports),
	};
}

const helloResult = {
	v: 1,
	scopes: [],
	collections: [],
	sync: { state: "off" },
};
const openedEvent = {
	event: "devices.opened",
	data: {
		capability: "camera",
		portId: "p1",
		kitProtocol: { name: "elata.contactless", version: 1 },
	},
};

describe("the client and device events", () => {
	const ready = async (
		answer: (f: { id: string; op: string }) => unknown = (f) =>
			f.op === "hello"
				? { id: f.id, ok: true, result: helloResult }
				: { id: f.id, ok: true, result: { state: "prompt" } },
	) => {
		const host = scripted(answer);
		const client = createProtocolClient(host.transport, { timeoutMs: 50 });
		await client.hello();
		return { host, client };
	};

	it("answers devices.open at once with the state", async () => {
		const { client } = await ready();
		await expect(
			client.request("devices.open", { capability: "camera", metrics: [] }),
		).resolves.toEqual({ state: "prompt" });
	});

	it("delivers the port next to the data of devices.opened", async () => {
		const { host, client } = await ready();
		const seen: ClientEvent[] = [];
		client.onEvent((e) => seen.push(e));
		const { port, closed } = fakePort();
		host.push(openedEvent, [port]);
		expect(seen).toHaveLength(1);
		const event = seen[0];
		expect(event).toMatchObject({ event: "devices.opened", port });
		expect("port" in (event as object)).toBe(true);
		expect((event as { data: object }).data).not.toHaveProperty("port");
		expect(closed.value).toBe(false);
	});

	it("drops devices.opened that arrives without a port", async () => {
		const { host, client } = await ready();
		const seen: ClientEvent[] = [];
		client.onEvent((e) => seen.push(e));
		host.push(openedEvent);
		expect(seen).toEqual([]);
	});

	it("closes a port that arrives on any other frame", async () => {
		const { host, client } = await ready();
		const seen: ClientEvent[] = [];
		client.onEvent((e) => seen.push(e));
		const a = fakePort();
		const b = fakePort();
		const c = fakePort();
		host.push(
			{ event: "devices.state", data: { capability: "camera", state: "running" } },
			[a.port],
		);
		host.push({ event: "devices.mystery", data: {} }, [b.port]);
		host.push({ id: "none", ok: true, result: {} }, [c.port]);
		expect(a.closed.value && b.closed.value && c.closed.value).toBe(true);
		expect(seen).toHaveLength(1);
		expect(seen[0]).toMatchObject({ event: "devices.state" });
	});

	it("closes the extra ports of devices.opened and keeps the first", async () => {
		const { host, client } = await ready();
		client.onEvent(() => undefined);
		const first = fakePort();
		const extra = fakePort();
		host.push(openedEvent, [first.port, extra.port]);
		expect(first.closed.value).toBe(false);
		expect(extra.closed.value).toBe(true);
	});

	it("holds events that arrive before the first listener and delivers them in order", async () => {
		const { host, client } = await ready();
		const { port } = fakePort();
		host.push({
			event: "devices.state",
			data: { capability: "camera", state: "acquiring" },
		});
		host.push(openedEvent, [port]);
		const seen: string[] = [];
		client.onEvent((e) => seen.push(e.event));
		expect(seen).toEqual(["devices.state", "devices.opened"]);
	});

	it("keeps only the newest held events and closes the dropped ports", async () => {
		const { host, client } = await ready();
		const first = fakePort();
		host.push(openedEvent, [first.port]);
		for (let i = 0; i < MAX_BUFFERED_EVENTS; i++)
			host.push({
				event: "devices.state",
				data: { capability: "camera", state: `s${i}` },
			});
		expect(first.closed.value).toBe(true);
		const seen: ClientEvent[] = [];
		client.onEvent((e) => seen.push(e));
		expect(seen).toHaveLength(MAX_BUFFERED_EVENTS);
	});

	it("closes the port of an event nobody is left to hear", async () => {
		const { host, client } = await ready();
		const off = client.onEvent(() => undefined);
		off();
		const lost = fakePort();
		host.push(openedEvent, [lost.port]);
		expect(lost.closed.value).toBe(true);
	});

	it("closes held ports when the client closes", async () => {
		const { host, client } = await ready();
		const held = fakePort();
		host.push(openedEvent, [held.port]);
		client.close();
		expect(held.closed.value).toBe(true);
	});

	it("keeps delivering when a listener throws", async () => {
		const { host, client } = await ready();
		const seen: string[] = [];
		client.onEvent(() => {
			throw new Error("app bug");
		});
		client.onEvent((e) => seen.push(e.event));
		host.push({
			event: "devices.revoked",
			data: { capability: "camera" },
		});
		host.push({
			event: "devices.state",
			data: { capability: "camera", state: "stopped" },
		});
		expect(seen).toEqual(["devices.revoked", "devices.state"]);
	});

	it("maps unknown_op to capability_unsupported for devices.* and catalog.list only", async () => {
		const { client } = await ready((f) =>
			f.op === "hello"
				? { id: f.id, ok: true, result: helloResult }
				: { id: f.id, ok: false, error: { code: "unknown_op" } },
		);
		await expect(
			client.request("devices.open", { capability: "camera", metrics: [] }),
		).rejects.toMatchObject({ code: "capability_unsupported" });
		await expect(client.request("catalog.list", {})).rejects.toMatchObject({
			code: "capability_unsupported",
		});
		await expect(
			client.request("records.list", { collection: "journal" }),
		).rejects.toMatchObject({ code: "unknown_op" });
	});

	it("passes the host's detail token on the error", async () => {
		const { client } = await ready((f) =>
			f.op === "hello"
				? { id: f.id, ok: true, result: helloResult }
				: {
						id: f.id,
						ok: false,
						error: { code: "permission_denied", detail: "prompt_timeout" },
					},
		);
		const error = await client
			.request("devices.open", { capability: "camera", metrics: [] })
			.catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ProtocolError);
		expect(error).toMatchObject({
			code: "permission_denied",
			detail: "prompt_timeout",
		});
	});

	it("fails a request at once, as internal, when the host's error code is one this client does not know", async () => {
		const { client } = await ready((f) =>
			f.op === "hello"
				? { id: f.id, ok: true, result: helloResult }
				: {
						id: f.id,
						ok: false,
						error: { code: "teapot", message: "short and stout" },
					},
		);
		await expect(
			client.request("devices.open", { capability: "camera", metrics: [] }),
		).rejects.toMatchObject({ code: "internal", message: "short and stout" });
	});

	it("fails a request at once with the host's code when its detail is too long", async () => {
		const { client } = await ready((f) =>
			f.op === "hello"
				? { id: f.id, ok: true, result: helloResult }
				: {
						id: f.id,
						ok: false,
						error: { code: "permission_denied", detail: "x".repeat(65) },
					},
		);
		const error = await client
			.request("devices.open", { capability: "camera", metrics: [] })
			.catch((e: unknown) => e);
		expect(error).toMatchObject({ code: "permission_denied" });
		expect((error as ProtocolError).detail).toBeUndefined();
	});

	it("never leaves a devices.* request pending past the timeout", async () => {
		const { client } = await ready((f) =>
			f.op === "hello" ? { id: f.id, ok: true, result: helloResult } : undefined,
		);
		await expect(
			client.request("devices.open", { capability: "camera", metrics: [] }),
		).rejects.toMatchObject({ code: "timeout" });
	});
});

describe("app.devices", () => {
	it("asks the host and hands over the events and the catalog", async () => {
		const host = scripted((f) => {
			if (f.op === "hello") return { id: f.id, ok: true, result: helloResult };
			if (f.op === "catalog.list")
				return {
					id: f.id,
					ok: true,
					result: { metrics: [], features: [], nextCursor: "n" },
				};
			return { id: f.id, ok: true, result: { state: "acquiring" } };
		});
		const app = await platformApp(createProtocolClient(host.transport));
		// An event before the app listens is kept for it.
		const early = fakePort();
		host.push(openedEvent, [early.port]);
		const seen: ClientEvent[] = [];
		app.devices.onEvent((e) => seen.push(e));
		expect(seen).toHaveLength(1);
		await expect(
			app.devices.open({ capability: "camera", metrics: ["a.b"] }),
		).resolves.toEqual({ state: "acquiring" });
		await expect(app.devices.catalog({ limit: 10 })).resolves.toMatchObject({
			nextCursor: "n",
		});
		app.close();
	});

	it("rejects with capability_unsupported outside the platform", async () => {
		const { connect } = await import("../../index");
		const app = await connect({ framed: false, standalone: "memory" });
		await expect(
			app.devices.open({ capability: "camera", metrics: [] }),
		).rejects.toMatchObject({ code: "capability_unsupported" });
		await expect(app.devices.catalog()).rejects.toMatchObject({
			code: "capability_unsupported",
		});
		expect(app.devices.onEvent(() => undefined)).toBeInstanceOf(Function);
	});
});
