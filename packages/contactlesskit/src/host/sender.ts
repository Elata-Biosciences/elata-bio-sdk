import { parseContactlessMessage } from "../parse";
import {
	CONTACTLESS_PROTOCOL,
	type ContactlessMessage,
	type PortCapability,
} from "../protocol";

/** The part of a `MessagePort` the sender needs. */
export interface PortSink {
	postMessage(message: unknown): void;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
	? Omit<T, K>
	: never;

/**
 * A message without what the sender stamps on: the protocol id, `seq` and
 * `tMs`. The host builds these; it never numbers or times a message itself.
 */
export type MessageBody = DistributiveOmit<
	ContactlessMessage,
	"proto" | "seq" | "tMs"
>;

export interface PortSender {
	/**
	 * Stamps `proto`, the next `seq` and `tMs`, checks the result against the
	 * protocol and posts it. Returns false, and posts nothing, when the message
	 * does not belong on this port or does not pass the protocol's checks (for
	 * example a field that is not plain data). Fields the protocol does not
	 * name are dropped, so a stray field never reaches the app.
	 */
	send(body: MessageBody): boolean;
	/** The `seq` of the last message sent; 0 before the first. */
	readonly lastSeq: number;
}

/**
 * Sends the messages of one port. `clock` is the host's monotonic clock in
 * milliseconds (for example `() => performance.now()`); `tMs` is the time since
 * the sender was made, which is the moment the host opens the port, so `tMs` is
 * 0 at `devices.opened`. `tMs` never goes backwards.
 */
export function createPortSender(options: {
	sink: PortSink;
	capability: PortCapability;
	clock: () => number;
}): PortSender {
	const { sink, capability, clock } = options;
	const origin = clock();
	let seq = 0;
	let lastT = 0;
	return {
		send(body) {
			const raw = clock() - origin;
			const tMs = Math.max(
				lastT,
				Number.isFinite(raw) ? Math.round(raw) : 0,
				0,
			);
			const candidate = {
				...body,
				proto: CONTACTLESS_PROTOCOL,
				seq: seq + 1,
				tMs,
			};
			const message = parseContactlessMessage(candidate, capability);
			if (!message) return false;
			seq += 1;
			lastT = tMs;
			sink.postMessage(message);
			return true;
		},
		get lastSeq() {
			return seq;
		},
	};
}
