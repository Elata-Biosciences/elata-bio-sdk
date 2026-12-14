/**
 * Handshake. The host posts one init message into the app frame with a
 * `MessagePort` transferred; the app captures the port once, and every later
 * frame travels over it. Same shape as the `app-metrics` and
 * `biosignal-session` handshakes, on its own message kind.
 *
 * Trust: the host posts with `targetOrigin "*"` to the frame it created, so
 * trust moves to the captured port. The app accepts only the first valid init;
 * later ones (duplicate or forged) find no listener.
 */
import { ProtocolError } from "./errors";
import { isPlainObject } from "./json";
import { PROTOCOL_LIMITS } from "./records";
import {
	PROTOCOL_NAME,
	PROTOCOL_VERSIONS,
	isProtocolVersionList,
	negotiateProtocolVersion,
} from "./version";

export const APP_INIT_MESSAGE_KIND = "__elata_app_init" as const;

export interface AppInitMessage {
	kind: typeof APP_INIT_MESSAGE_KIND;
	protocol: typeof PROTOCOL_NAME;
	/** Versions the host offers. The app still sends hello to settle one. */
	versions: number[];
}

export function isAppInitMessage(value: unknown): value is AppInitMessage {
	return (
		isPlainObject(value) &&
		value.kind === APP_INIT_MESSAGE_KIND &&
		value.protocol === PROTOCOL_NAME &&
		isProtocolVersionList(value.versions)
	);
}

/** Delivers the init into the app frame; in production, `contentWindow.postMessage(message, "*", transfer)`. */
export type InitPoster = (
	message: AppInitMessage,
	transfer: Transferable[],
) => void;

/** Host side: create a channel, post init with `port2`, keep `port1`. */
export function postAppInit(
	post: InitPoster,
	channel: MessageChannel = new MessageChannel(),
	versions: readonly number[] = PROTOCOL_VERSIONS,
): { port1: MessagePort; channel: MessageChannel } {
	post(
		{
			kind: APP_INIT_MESSAGE_KIND,
			protocol: PROTOCOL_NAME,
			versions: [...versions],
		},
		[channel.port2],
	);
	return { port1: channel.port1, channel };
}

export interface HandshakeMessageTarget {
	addEventListener(
		type: "message",
		listener: (event: MessageEvent) => void,
	): void;
	removeEventListener(
		type: "message",
		listener: (event: MessageEvent) => void,
	): void;
}

export interface CaptureAppInitOptions {
	/** Defaults to the global window. */
	target?: HandshakeMessageTarget;
	/** Defaults to the protocol's handshake timeout; `Infinity` disables it. */
	timeoutMs?: number;
	/** Versions the app speaks; defaults to this package's. */
	versions?: readonly number[];
	setTimeoutFn?: (callback: () => void, ms: number) => unknown;
	clearTimeoutFn?: (handle: unknown) => void;
}

/**
 * App side: capture the init port once.
 *
 * - Other messages, and inits without a port, are ignored.
 * - A valid init that shares no version rejects with `protocol_mismatch`.
 * - With no valid init in time, rejects with `handshake_timeout`.
 */
export function captureAppInitPort(
	options: CaptureAppInitOptions = {},
): Promise<MessagePort> {
	const target =
		options.target ?? (globalThis as unknown as HandshakeMessageTarget);
	const timeoutMs = options.timeoutMs ?? PROTOCOL_LIMITS.handshakeTimeoutMs;
	const versions = options.versions ?? PROTOCOL_VERSIONS;
	const setTimeoutFn =
		options.setTimeoutFn ??
		((cb: () => void, ms: number) => setTimeout(cb, ms));
	const clearTimeoutFn =
		options.clearTimeoutFn ??
		((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));

	return new Promise<MessagePort>((resolve, reject) => {
		let timer: unknown = null;
		let settled = false;
		const settle = (action: () => void) => {
			if (settled) return;
			settled = true;
			target.removeEventListener("message", onMessage);
			if (timer !== null) clearTimeoutFn(timer);
			action();
		};

		function onMessage(event: MessageEvent) {
			if (!isAppInitMessage(event.data)) return;
			const port = event.ports?.[0];
			if (!port) return;
			if (negotiateProtocolVersion(event.data.versions, versions) === null) {
				settle(() =>
					reject(
						new ProtocolError(
							"protocol_mismatch",
							`host offers ${event.data.versions.join(",")}; app speaks ${versions.join(",")}`,
						),
					),
				);
				return;
			}
			settle(() => resolve(port));
		}

		target.addEventListener("message", onMessage);
		if (Number.isFinite(timeoutMs)) {
			timer = setTimeoutFn(() => {
				settle(() =>
					reject(
						new ProtocolError(
							"handshake_timeout",
							`no app init received within ${timeoutMs} ms`,
						),
					),
				);
			}, timeoutMs);
		}
	});
}
