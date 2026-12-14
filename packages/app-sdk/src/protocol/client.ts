/**
 * The app end of the port: sends requests, matches responses by id, checks
 * every result against the shape its op promises, and passes host events on.
 * `app-sdk`'s main API and `app-sdk/storage` speak through it; apps normally
 * never use it directly.
 */
import { ProtocolError } from "./errors";
import { parseHostMessage, validateOpResult } from "./messages";
import type {
	ClientOp,
	DevicesOpenedEventData,
	HelloResultV1,
	HostEvent,
	OpResults,
} from "./messages";
import { PROTOCOL_VERSIONS } from "./version";

/**
 * A two-way frame channel. {@link portTransport} wraps a `MessagePort`. The
 * listener gets the ports that came with a frame as a second argument; a
 * transport that cannot carry ports may leave it out.
 */
export interface FrameTransport {
	send(frame: unknown): void;
	receive(
		listener: (frame: unknown, ports?: readonly MessagePort[]) => void,
	): void;
	close(): void;
}

export function portTransport(port: MessagePort): FrameTransport {
	return {
		send: (frame) => port.postMessage(frame),
		receive(listener) {
			port.onmessage = (event: MessageEvent) =>
				listener(event.data, event.ports);
		},
		close: () => port.close(),
	};
}

/**
 * `devices.opened` as the client delivers it: the port that came with the
 * frame sits next to `data`, never inside it. An event whose port is missing
 * is dropped.
 */
export interface DevicesOpenedClientEvent {
	event: "devices.opened";
	data: DevicesOpenedEventData;
	port: MessagePort;
}

/** What {@link ProtocolClient.onEvent} delivers. */
export type ClientEvent =
	| Exclude<HostEvent, { event: "devices.opened" }>
	| DevicesOpenedClientEvent;

/**
 * What an event listener returns: `false` declines the event, anything else
 * (including nothing) takes it. `void` stays in the union so a listener written
 * as a plain callback needs no `return`.
 */
// biome-ignore lint/suspicious/noConfusingVoidType: plain callbacks return nothing
export type EventClaim = boolean | void;

/** Events held for a listener that has not registered yet. */
export const MAX_BUFFERED_EVENTS = 32;

/**
 * Delivers events to listeners. Until the first listener registers, events
 * are held (at most {@link MAX_BUFFERED_EVENTS}, the oldest dropped first) and
 * handed to that listener when it registers. Once a listener has registered,
 * an event with no listener left is dropped.
 *
 * A listener that returns `false` declines the event: it is not the owner of
 * what the event carries (a port). Any other return value, including nothing,
 * means the listener took it, so an app's own listener that attaches to a port
 * keeps working without knowing about this rule. `release` runs on every event
 * that is dropped, that every listener declined, or that is left over at
 * `close`, so a port is never leaked.
 */
export function createEventFanout<E>(release: (event: E) => void): {
	push(event: E): void;
	subscribe(listener: (event: E) => EventClaim): () => void;
	close(): void;
} {
	const listeners = new Set<(event: E) => EventClaim>();
	let held: E[] = [];
	let everListened = false;
	let closed = false;
	/** True when the listener took the event; a listener that throws took it. */
	const call = (fn: (event: E) => EventClaim, event: E): boolean => {
		try {
			return fn(event) !== false;
		} catch {
			// One listener's error must not stop the others or lose later events.
			return true;
		}
	};
	return {
		push(event) {
			if (listeners.size > 0) {
				let taken = false;
				for (const fn of [...listeners]) if (call(fn, event)) taken = true;
				if (!taken) release(event);
				return;
			}
			if (everListened || closed) {
				release(event);
				return;
			}
			held.push(event);
			while (held.length > MAX_BUFFERED_EVENTS) {
				const dropped = held.shift();
				if (dropped !== undefined) release(dropped);
			}
		},
		subscribe(listener) {
			listeners.add(listener);
			everListened = true;
			const backlog = held;
			held = [];
			for (const event of backlog) if (!call(listener, event)) release(event);
			return () => {
				listeners.delete(listener);
			};
		},
		close() {
			closed = true;
			listeners.clear();
			for (const event of held) release(event);
			held = [];
		},
	};
}

function closePorts(ports: readonly MessagePort[] | undefined): void {
	if (!ports) return;
	for (const port of ports) {
		try {
			port.close();
		} catch {
			// Already closed: nothing is held.
		}
	}
}

function closeEventPort(event: ClientEvent): void {
	if (event.event === "devices.opened") closePorts([event.port]);
}

export interface ProtocolClientOptions {
	versions?: readonly number[];
	sdkVersion?: string;
	/** Per-request wait. Default 10 s; `Infinity` waits forever. */
	timeoutMs?: number;
}

export type RequestParams<Op extends ClientOp> = Op extends "hello"
	? never
	: Extract<import("./messages").ClientRequest, { op: Op }>["params"];

export interface ProtocolClient {
	/** Settles the version; must come first. */
	hello(): Promise<HelloResultV1>;
	request<Op extends Exclude<ClientOp, "hello">>(
		op: Op,
		params: RequestParams<Op>,
	): Promise<OpResults[Op]>;
	/**
	 * Events that arrived before the first listener registered (at most
	 * {@link MAX_BUFFERED_EVENTS}, the oldest dropped first) are delivered to
	 * it when it registers.
	 */
	onEvent(listener: (event: ClientEvent) => EventClaim): () => void;
	/** Fails every pending request with `disposed` and closes the transport. */
	close(): void;
}

interface Pending {
	op: ClientOp;
	resolve(value: unknown): void;
	reject(error: ProtocolError): void;
	timer: ReturnType<typeof setTimeout> | null;
}

export function createProtocolClient(
	transport: FrameTransport,
	options: ProtocolClientOptions = {},
): ProtocolClient {
	const pending = new Map<string, Pending>();
	const events = createEventFanout<ClientEvent>(closeEventPort);
	const timeoutMs = options.timeoutMs ?? 10_000;
	let version: number | null = null;
	let closed = false;
	let next = 0;

	transport.receive((frame, ports) => {
		const parsed = parseHostMessage(frame);
		if (!parsed.ok) {
			closePorts(ports);
			return;
		}
		const message = parsed.value;
		if ("event" in message) {
			if (message.event === "devices.opened") {
				const port = ports?.[0];
				if (!port) return;
				closePorts(ports?.slice(1));
				events.push({ event: "devices.opened", data: message.data, port });
				return;
			}
			// A port on any other event is closed, not delivered.
			closePorts(ports);
			events.push(message);
			return;
		}
		closePorts(ports);
		const waiting = pending.get(message.id);
		if (!waiting) return;
		pending.delete(message.id);
		if (waiting.timer !== null) clearTimeout(waiting.timer);
		if (!message.ok) {
			// An older host does not know `devices.*` or `catalog.list` and
			// answers `unknown_op`.
			const code =
				message.error.code === "unknown_op" &&
				(waiting.op.startsWith("devices.") || waiting.op === "catalog.list")
					? "capability_unsupported"
					: message.error.code;
			waiting.reject(
				new ProtocolError(code, message.error.message, message.error.detail),
			);
			return;
		}
		const checked = validateOpResult(waiting.op, message.result);
		if (checked.ok) waiting.resolve(checked.value);
		else
			waiting.reject(
				new ProtocolError(
					"invalid_message",
					`host answered ${waiting.op} with ${checked.issues.join("; ")}`,
				),
			);
	});

	const send = <T>(
		op: ClientOp,
		params: unknown,
		withVersion: boolean,
	): Promise<T> => {
		if (closed) return Promise.reject(new ProtocolError("disposed"));
		const id = `r${++next}`;
		return new Promise<T>((resolve, reject) => {
			const timer = Number.isFinite(timeoutMs)
				? setTimeout(() => {
						pending.delete(id);
						reject(new ProtocolError("timeout", `${op} got no answer`));
					}, timeoutMs)
				: null;
			pending.set(id, {
				op,
				resolve: resolve as (value: unknown) => void,
				reject,
				timer,
			});
			try {
				transport.send(
					withVersion ? { v: version, id, op, params } : { id, op, params },
				);
			} catch (error) {
				pending.delete(id);
				if (timer !== null) clearTimeout(timer);
				reject(
					new ProtocolError(
						"transport",
						error instanceof Error ? error.message : "send failed",
					),
				);
			}
		});
	};

	return {
		async hello() {
			const params: { versions: number[]; sdkVersion?: string } = {
				versions: [...(options.versions ?? PROTOCOL_VERSIONS)],
			};
			if (options.sdkVersion) params.sdkVersion = options.sdkVersion;
			const result = await send<HelloResultV1>("hello", params, false);
			version = result.v;
			return result;
		},
		request(op, params) {
			if (version === null)
				return Promise.reject(
					new ProtocolError("not_ready", "call hello first"),
				);
			return send(op, params, true);
		},
		onEvent(listener) {
			return events.subscribe(listener);
		},
		close() {
			if (closed) return;
			closed = true;
			for (const [id, waiting] of pending) {
				if (waiting.timer !== null) clearTimeout(waiting.timer);
				waiting.reject(new ProtocolError("disposed"));
				pending.delete(id);
			}
			events.close();
			transport.close();
		},
	};
}
