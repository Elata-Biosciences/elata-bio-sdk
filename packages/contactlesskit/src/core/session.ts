import type {
	DeviceChannel,
	DeviceEvent,
	DevicesOpenParams,
} from "@elata-biosciences/app-sdk";

/**
 * The device session every Elata device-port kit uses: it calls
 * `devices.open`, follows the host's `devices.*` events for one capability,
 * takes the port from `devices.opened` and delivers the port's messages to
 * typed handlers. ContactlessKit and the devices kit are thin wrappers over
 * it, so a rule about opening, refusals, port swaps or revocation is written
 * once.
 *
 * It sets no timeout on the port. `acquiring` can last as long as the person
 * needs (a headband waits for a click on Connect in the host's sheet after
 * every page load), so a long wait is normal, never an error.
 */

/** What the host says about the port it delivered. */
export interface PortInfo {
	portId: string;
	kitProtocol: { name: string; version: number };
	/** Wall-clock epoch milliseconds of `tMs = 0` on this port, when the host says. */
	t0EpochMs?: number;
	/** Minutes east of UTC at `t0EpochMs`, when the host says. */
	tzOffsetMinutes?: number;
	/**
	 * The grant groups the person granted on this port, when the host says.
	 * Missing means "not stated", never "none".
	 */
	groups?: string[];
}

/** One `devices.state` event (or a revocation) for this session's capability. */
export interface DeviceStateInfo {
	/** The host's state word, or `revoked`. An unknown word arrives as it was sent. */
	state: string;
	code?: string;
	/** A token that says more (`prompt_timeout`, `time_limit`, ...). Unknown tokens arrive as sent. */
	detail?: string;
	/** With `revoked`: the groups the person switched off, when the host says. */
	groups?: string[];
}

/** When a value was taken, in the shape an observation's `observedAt` has. */
export interface ObservedAt {
	startUtcMs: number;
	endUtcMs: number;
	tzOffsetMinutes: number;
}

/**
 * Epoch times for a window on a port. `tMs` is the window's end on the port's
 * clock and `windowMs` its length. Null when the host did not say when the
 * port's clock started, because then there is no honest wall-clock time.
 */
export function observedAtFor(
	info: Pick<PortInfo, "t0EpochMs" | "tzOffsetMinutes">,
	tMs: number,
	windowMs = 0,
): ObservedAt | null {
	if (info.t0EpochMs === undefined || info.tzOffsetMinutes === undefined) {
		return null;
	}
	if (!Number.isFinite(tMs) || !Number.isFinite(windowMs) || windowMs < 0) {
		return null;
	}
	return {
		startUtcMs: info.t0EpochMs + tMs - windowMs,
		endUtcMs: info.t0EpochMs + tMs,
		tzOffsetMinutes: info.tzOffsetMinutes,
	};
}

/** The part of `MessagePort` a session reads. */
interface ReadablePort {
	addEventListener(
		type: "message",
		listener: (event: { data: unknown }) => void,
	): void;
	removeEventListener(
		type: "message",
		listener: (event: { data: unknown }) => void,
	): void;
	start?: () => void;
	close(): void;
}

/** What a kit tells the session about its port protocol. */
export interface PortSessionSpec<M extends { type: string }> {
	/** The kit protocol a port must announce, for example `elata.devices` at 1. */
	kitProtocol: { name: string; version: number };
	/** Reads one port message; null for anything this port does not carry. */
	parse(data: unknown): M | null;
	/** Builds the kit's own error for a refusal or a closed session. */
	error(code: string, message: string, detail?: string): Error;
}

export interface PortSession<M extends { type: string }> {
	readonly capability: string;
	/** The latest device state: the host's immediate answer, then its events. */
	readonly deviceState: string;
	/** The open port, or null before it arrives and after it closes. */
	readonly port: PortInfo | null;
	/**
	 * Resolves when the host delivers the port. Rejects with the kit's error
	 * when the person denies, the device is unavailable or the grant is
	 * revoked, or when the session closes first.
	 */
	readonly ready: Promise<PortInfo>;
	/** Handle one message type of this port; returns the unsubscribe. */
	on<K extends M["type"]>(
		type: K,
		handler: (message: Extract<M, { type: K }>) => void,
	): () => void;
	/** Every device state the host reports for this capability. */
	onDeviceState(listener: (state: DeviceStateInfo) => void): () => void;
	/** See {@link observedAtFor}; uses the current port's clock. */
	observedAt(tMs: number, windowMs?: number): ObservedAt | null;
	/** Closes the port. The host sees the port close and stops the sensor. */
	close(): void;
}

function closeQuietly(port: { close(): void }): void {
	try {
		port.close();
	} catch {
		// Already closed.
	}
}

type AnyHandler<M> = (message: M) => void;

/**
 * Ask the host for a port and handle what it sends. Returns once the host has
 * answered (`prompt` or `acquiring`); the port arrives later with
 * `devices.opened`. If the host opens the capability again, the new port
 * replaces the old one. The host's refusals to the request itself reject this
 * call with the host's own error; refusals that come as events reject
 * `ready`.
 */
export async function openPortSession<M extends { type: string }>(
	channel: DeviceChannel,
	request: DevicesOpenParams,
	spec: PortSessionSpec<M>,
): Promise<PortSession<M>> {
	const { capability } = request;
	const handlers = new Map<string, Set<AnyHandler<M>>>();
	const stateListeners = new Set<(state: DeviceStateInfo) => void>();
	let info: PortInfo | null = null;
	let port: ReadablePort | null = null;
	let detach: () => void = () => undefined;
	let deviceState = "prompt";
	let closed = false;
	let settled = false;
	// True from a denied, unavailable, stopped or revoked state until the host
	// starts again with a state of its own. A port that arrives meanwhile is
	// one nobody asked for: it is closed, never listened to.
	let refused = false;
	let resolveReady: (info: PortInfo) => void = () => undefined;
	let rejectReady: (error: Error) => void = () => undefined;
	const ready = new Promise<PortInfo>((resolve, reject) => {
		resolveReady = resolve;
		rejectReady = reject;
	});
	// A caller that only registers handlers must not see an unhandled rejection.
	ready.catch(() => undefined);
	const fail = (error: Error) => {
		if (settled) return;
		settled = true;
		rejectReady(error);
	};

	const deliver = (message: M) => {
		for (const handler of [...(handlers.get(message.type) ?? [])]) {
			try {
				handler(message);
			} catch {
				// An app handler's error must not break the stream.
			}
		}
	};

	const listen = (next: ReadablePort): (() => void) => {
		const listener = (event: { data: unknown }) => {
			const message = spec.parse(event.data);
			if (message) deliver(message);
		};
		next.addEventListener("message", listener);
		next.start?.();
		return () => next.removeEventListener("message", listener);
	};

	const dropPort = () => {
		detach();
		detach = () => undefined;
		if (port) closeQuietly(port);
		port = null;
		info = null;
	};

	const notify = (state: DeviceStateInfo) => {
		for (const listener of [...stateListeners]) {
			try {
				listener(state);
			} catch {
				// An app listener's error must not stop the others.
			}
		}
	};

	const onEvent = (event: DeviceEvent): false | undefined => {
		// Decline what this session does not own (another capability, or a
		// session that is over). It never closes such a port itself: another
		// listener on the channel may be reading it. The channel closes a port
		// every listener declined.
		if (event.data.capability !== capability) return false;
		if (closed) return false;
		switch (event.event) {
			case "devices.state": {
				const { state, code, detail } = event.data;
				deviceState = state;
				refused =
					state === "denied" || state === "unavailable" || state === "stopped";
				const entry: DeviceStateInfo = { state };
				if (code !== undefined) entry.code = code;
				if (detail !== undefined) entry.detail = detail;
				notify(entry);
				if (state === "denied" || state === "unavailable") {
					const fallback =
						state === "denied" ? "permission_denied" : "device_unavailable";
					fail(
						spec.error(code ?? fallback, `the host reported ${state}`, detail),
					);
				} else if (state === "stopped") {
					dropPort();
					fail(spec.error("disposed", "the device stopped before it opened"));
				}
				return;
			}
			case "devices.revoked": {
				refused = true;
				deviceState = "revoked";
				dropPort();
				const entry: DeviceStateInfo = {
					state: "revoked",
					code: "permission_revoked",
				};
				if (event.data.groups !== undefined)
					entry.groups = [...event.data.groups];
				notify(entry);
				fail(spec.error("permission_revoked", "the grant was revoked"));
				return;
			}
			case "devices.opened": {
				// After a refusal this session reads no port; decline it so the
				// channel closes it unless another listener took it.
				if (refused) return false;
				const { kitProtocol } = event.data;
				if (
					kitProtocol.name !== spec.kitProtocol.name ||
					kitProtocol.version !== spec.kitProtocol.version
				) {
					// A port this client cannot read: close it, never listen to it.
					closeQuietly(event.port);
					fail(
						spec.error(
							"capability_unsupported",
							`the port speaks ${kitProtocol.name}/${kitProtocol.version}`,
							"kit_protocol",
						),
					);
					return;
				}
				dropPort();
				const next: PortInfo = {
					portId: event.data.portId,
					kitProtocol: { ...kitProtocol },
				};
				if (event.data.t0EpochMs !== undefined)
					next.t0EpochMs = event.data.t0EpochMs;
				if (event.data.tzOffsetMinutes !== undefined)
					next.tzOffsetMinutes = event.data.tzOffsetMinutes;
				if (event.data.groups !== undefined)
					next.groups = [...event.data.groups];
				port = event.port as unknown as ReadablePort;
				info = next;
				detach = listen(port);
				if (!settled) {
					settled = true;
					resolveReady(next);
				}
				return;
			}
		}
	};

	// Listen before asking, so no event between the answer and now is missed.
	const unsubscribe = channel.onEvent(onEvent);
	try {
		const answer = await channel.open(request);
		if (!closed && deviceState === "prompt") deviceState = answer.state;
	} catch (error) {
		closed = true;
		unsubscribe();
		dropPort();
		throw error;
	}

	return {
		capability,
		get deviceState() {
			return deviceState;
		},
		get port() {
			return info;
		},
		ready,
		on(type, handler) {
			const key = type as string;
			let set = handlers.get(key);
			if (!set) {
				set = new Set();
				handlers.set(key, set);
			}
			set.add(handler as unknown as AnyHandler<M>);
			return () => {
				set?.delete(handler as unknown as AnyHandler<M>);
			};
		},
		onDeviceState(listener) {
			stateListeners.add(listener);
			return () => {
				stateListeners.delete(listener);
			};
		},
		observedAt(tMs, windowMs) {
			return info ? observedAtFor(info, tMs, windowMs) : null;
		},
		close() {
			if (closed) return;
			closed = true;
			unsubscribe();
			dropPort();
			handlers.clear();
			stateListeners.clear();
			fail(spec.error("disposed", "the session was closed"));
		},
	};
}
