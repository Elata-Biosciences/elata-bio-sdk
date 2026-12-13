import { STANDALONE_PORT_MESSAGE } from "../protocol";

/** The part of a frame's window the handoff posts to. */
export interface FrameWindowLike {
	postMessage(
		message: unknown,
		targetOrigin: string,
		transfer: Transferable[],
	): void;
}

/**
 * For the standalone host: hand the port to the app's frame, which waits for it
 * with `receiveStandalonePort`. `targetOrigin` is required and must be the
 * frame's real origin; `"*"`, an empty value and anything that is not an origin
 * throw, so a port can never be posted to whichever page happens to be there.
 * An app in a frame with an opaque origin cannot receive a port this way.
 */
export function handPortToFrame(
	frame: FrameWindowLike,
	port: MessagePort,
	options: { targetOrigin: string },
): void {
	const { targetOrigin } = options;
	let origin: string | null = null;
	try {
		origin = new URL(targetOrigin).origin;
	} catch {
		origin = null;
	}
	if (
		typeof targetOrigin !== "string" ||
		targetOrigin === "*" ||
		origin === null ||
		origin === "null" ||
		origin !== targetOrigin
	) {
		throw new TypeError(
			"targetOrigin must be the frame's origin, such as https://app.example, and never '*'",
		);
	}
	frame.postMessage({ type: STANDALONE_PORT_MESSAGE }, targetOrigin, [port]);
}
