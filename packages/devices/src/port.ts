import { parseDevicesMessage } from "./parse";
import type { DevicesMessage, DevicesMessageType } from "./protocol";

/** The part of `MessagePort` the client needs. */
export interface DevicesPortLike {
	addEventListener(
		type: "message",
		listener: (event: { data: unknown }) => void,
	): void;
	removeEventListener(
		type: "message",
		listener: (event: { data: unknown }) => void,
	): void;
	start?: () => void;
}

export type DevicesHandlers = {
	[K in DevicesMessageType]?: (
		message: Extract<DevicesMessage, { type: K }>,
	) => void;
};

/**
 * Deliver one device port's messages to typed handlers. Messages that are not
 * part of the protocol are ignored. A handler that throws does not stop
 * delivery of later messages. Returns a function that stops listening.
 *
 * Most apps use `openDevice` instead, which also asks the host for the port.
 */
export function subscribeDevicesPort(
	port: DevicesPortLike,
	handlers: DevicesHandlers,
): () => void {
	const listener = (event: { data: unknown }) => {
		const message = parseDevicesMessage(event.data);
		if (!message) return;
		const handler = (
			handlers as Record<string, ((m: DevicesMessage) => void) | undefined>
		)[message.type];
		if (!handler) return;
		try {
			handler(message);
		} catch {
			// An app handler's error must not break the stream.
		}
	};
	port.addEventListener("message", listener);
	port.start?.();
	return () => port.removeEventListener("message", listener);
}
