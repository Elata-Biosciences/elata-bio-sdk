/**
 * The app end of the port: sends requests, matches responses by id, checks
 * every result against the shape its op promises, and passes host events on.
 * `app-sdk`'s main API and `app-sdk/storage` speak through it; apps normally
 * never use it directly.
 */
import { ProtocolError } from "./errors";
import { parseHostMessage, validateOpResult } from "./messages";
import type { ClientOp, HelloResultV1, HostEvent, OpResults } from "./messages";
import { PROTOCOL_VERSIONS } from "./version";

/** A two-way frame channel. {@link portTransport} wraps a `MessagePort`. */
export interface FrameTransport {
	send(frame: unknown): void;
	receive(listener: (frame: unknown) => void): void;
	close(): void;
}

export function portTransport(port: MessagePort): FrameTransport {
	return {
		send: (frame) => port.postMessage(frame),
		receive(listener) {
			port.onmessage = (event: MessageEvent) => listener(event.data);
		},
		close: () => port.close(),
	};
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
	onEvent(listener: (event: HostEvent) => void): () => void;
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
	const listeners = new Set<(event: HostEvent) => void>();
	const timeoutMs = options.timeoutMs ?? 10_000;
	let version: number | null = null;
	let closed = false;
	let next = 0;

	transport.receive((frame) => {
		const parsed = parseHostMessage(frame);
		if (!parsed.ok) return;
		const message = parsed.value;
		if ("event" in message) {
			for (const fn of listeners) fn(message);
			return;
		}
		const waiting = pending.get(message.id);
		if (!waiting) return;
		pending.delete(message.id);
		if (waiting.timer !== null) clearTimeout(waiting.timer);
		if (!message.ok) {
			waiting.reject(
				new ProtocolError(message.error.code, message.error.message),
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
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		close() {
			if (closed) return;
			closed = true;
			for (const [id, waiting] of pending) {
				if (waiting.timer !== null) clearTimeout(waiting.timer);
				waiting.reject(new ProtocolError("disposed"));
				pending.delete(id);
			}
			listeners.clear();
			transport.close();
		},
	};
}
