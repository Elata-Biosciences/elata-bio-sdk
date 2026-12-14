import { ContactlessError } from "./errors";
import { STANDALONE_PORT_MESSAGE } from "./protocol";

/** The part of a window that receives the port. */
export interface PortHandoffTarget {
	addEventListener(
		type: "message",
		listener: (event: HandoffEvent) => void,
	): void;
	removeEventListener(
		type: "message",
		listener: (event: HandoffEvent) => void,
	): void;
}

export interface HandoffEvent {
	data: unknown;
	origin: string;
	source?: unknown;
	ports: readonly MessagePort[];
}

export interface ReceiveStandalonePortOptions {
	/** Where the host's message arrives: normally the app's own window. */
	target: PortHandoffTarget;
	/**
	 * The origin the host posts from, for example `https://host.example`.
	 * Required: a message from any other origin is ignored. `"*"` is refused.
	 */
	hostOrigin: string;
	/** The window the message must come from (the parent), when the app knows it. */
	source?: unknown;
	/** How long to wait for the host. Default 5000 ms. */
	timeoutMs?: number;
}

/**
 * For an app outside the Elata host, framed by a page that runs the standalone
 * contactless host (`contactlesskit/host`): wait for the host to hand over the
 * port. Inside the Elata host there is nothing to wait for; the port arrives
 * with `devices.opened` and `openContactless` takes it from there.
 *
 * Only a message that comes from `hostOrigin` (and from `source`, when given),
 * has the type `elata.contactless:port` and carries a port is accepted. Reject
 * with `handshake_timeout` when none arrives in time.
 */
export function receiveStandalonePort(
	options: ReceiveStandalonePortOptions,
): Promise<MessagePort> {
	const { target, hostOrigin, source } = options;
	if (
		typeof hostOrigin !== "string" ||
		hostOrigin === "" ||
		hostOrigin === "*" ||
		hostOrigin === "null"
	) {
		return Promise.reject(
			new ContactlessError(
				"invalid_message",
				"hostOrigin must be the host's origin, never '*' or 'null'",
			),
		);
	}
	const timeoutMs = options.timeoutMs ?? 5000;
	return new Promise<MessagePort>((resolve, reject) => {
		const finish = () => {
			clearTimeout(timer);
			target.removeEventListener("message", onMessage);
		};
		const onMessage = (event: HandoffEvent) => {
			if (event.origin !== hostOrigin) return;
			if (source !== undefined && event.source !== source) return;
			const data = event.data;
			if (
				typeof data !== "object" ||
				data === null ||
				(data as { type?: unknown }).type !== STANDALONE_PORT_MESSAGE
			) {
				return;
			}
			const port = event.ports[0];
			if (!port) return;
			finish();
			resolve(port);
		};
		const timer = setTimeout(() => {
			finish();
			reject(
				new ContactlessError(
					"handshake_timeout",
					"the host did not hand over a port",
				),
			);
		}, timeoutMs);
		target.addEventListener("message", onMessage);
	});
}
