import { parseContactlessMessage } from "./parse";
import type {
	ContactlessMessage,
	PortCapability,
	PortMessageType,
} from "./protocol";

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

export type Handlers<C extends PortCapability = PortCapability> = {
	[K in PortMessageType<C>]?: (
		message: Extract<ContactlessMessage, { type: K }>,
	) => void;
};

/**
 * Deliver one port's messages to typed handlers. `capability` says which port
 * this is, so a message type that does not belong on it is ignored. Messages
 * that are not part of the protocol are ignored too. A handler that throws
 * does not stop delivery of later messages. Returns a function that stops
 * listening.
 */
export function subscribeContactlessPort<C extends PortCapability>(
	port: PortLike,
	capability: C,
	handlers: Handlers<C>,
): () => void {
	const listener = (event: { data: unknown }) => {
		const message = parseContactlessMessage(event.data, capability);
		if (!message) return;
		const table = handlers as unknown as Record<
			string,
			((m: ContactlessMessage) => void) | undefined
		>;
		const handler = table[message.type];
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
