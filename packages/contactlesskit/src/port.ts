import { parseCameraMessage } from "./parse";
import type { CameraMessage, CameraMessageType } from "./protocol";

/** The part of `MessagePort` the client needs. */
export interface PortLike {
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

export type Handlers = {
	[K in CameraMessageType]?: (
		message: Extract<CameraMessage, { type: K }>,
	) => void;
};

/**
 * Deliver the port's messages to typed handlers. Messages that are not part
 * of the protocol are ignored. A handler that throws does not stop delivery
 * of later messages. Returns a function that stops listening.
 */
export function subscribeCameraPort(
	port: PortLike,
	handlers: Handlers,
): () => void {
	const listener = (event: { data: unknown }) => {
		const message = parseCameraMessage(event.data);
		if (!message) return;
		const handler = handlers[message.type] as
			| ((m: CameraMessage) => void)
			| undefined;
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
