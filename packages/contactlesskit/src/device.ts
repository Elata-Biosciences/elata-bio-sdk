import type {
	DeviceChannel,
	DeviceEvent,
	DevicesOpenParams,
} from "@elata-biosciences/app-sdk";
import {
	MAX_CATALOG_LIMIT,
	clampCatalogLimit,
	parseCatalogPage,
	type CatalogCapability,
	type CatalogFeature,
	type CatalogMetric,
} from "./catalog";
import { ContactlessError } from "./errors";
import { subscribeContactlessPort, type Handlers, type PortLike } from "./port";
import {
	CONTACTLESS_PROTOCOL,
	PORT_MESSAGE_TYPES,
	type ContactlessMessage,
	type PortCapability,
	type PortMessageType,
} from "./protocol";

/** The kit protocol a port must announce for this client to use it. */
const KIT_NAME = CONTACTLESS_PROTOCOL.split("/")[0];
const KIT_VERSION = Number(CONTACTLESS_PROTOCOL.split("/")[1]);

/** What the host says about the port it delivered. */
export interface PortInfo {
	portId: string;
	kitProtocol: { name: string; version: number };
	/** Wall-clock epoch milliseconds of `tMs = 0` on this port, when the host says. */
	t0EpochMs?: number;
	/** Minutes east of UTC at `t0EpochMs`, when the host says. */
	tzOffsetMinutes?: number;
}

/** One `devices.state` event for this session's capability. */
export interface DeviceStateInfo {
	/** The host's state word. An unknown word arrives as it was sent. */
	state: string;
	code?: string;
	detail?: string;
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

export interface OpenContactlessOptions<C extends PortCapability> {
	capability: C;
	/**
	 * Catalog metric ids the app wants; the person grants them one by one.
	 * Give this, `groups`, or both.
	 */
	metrics?: readonly string[];
	/**
	 * Catalog grant groups the app wants whole. The groups are the ones its
	 * manifest `sensors` entry declares; each group's metrics come from the
	 * catalog, so no metric list is needed.
	 */
	groups?: readonly string[];
	/** Catalog feature kinds the app wants as a live stream, asked apart from readings. */
	features?: readonly string[];
	/** What the app is doing, for the host's capture indicator (`spot` or `monitor`). */
	intent?: string;
	/** How long the app expects to run, in seconds. */
	durationS?: number;
	/** Small plain values; the host ignores a hint it does not know. */
	hints?: Readonly<Record<string, string | number | boolean>>;
}

export interface ContactlessSession<C extends PortCapability> {
	readonly capability: C;
	/** The latest device state: the host's immediate answer, then its events. */
	readonly deviceState: string;
	/** The open port, or null before it arrives and after it closes. */
	readonly port: PortInfo | null;
	/**
	 * Resolves when the host delivers the port. Rejects with a
	 * `ContactlessError` when the person denies, the device is unavailable or
	 * the grant is revoked, or when the session closes first.
	 */
	readonly ready: Promise<PortInfo>;
	/** Handle one message type of this port; returns the unsubscribe. */
	on<K extends PortMessageType<C>>(
		type: K,
		handler: (message: Extract<ContactlessMessage, { type: K }>) => void,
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

type AnyHandler = (message: ContactlessMessage) => void;

/**
 * Live sessions per channel and capability. A `devices.opened` port reaches
 * every listener of the channel; the listener of a different capability must
 * not drop it silently, because the capability's own session may be gone
 * (closed, or never opened). It closes the port when no live session of the
 * port's capability is left to own it. When two sessions share a capability,
 * both receive the port and the last one to set it up keeps it (the host opens
 * one port per request, and the second replaces the first).
 */
const liveSessions = new WeakMap<object, Map<string, number>>();

function enterSession(channel: object, capability: string): () => void {
	let counts = liveSessions.get(channel);
	if (!counts) {
		counts = new Map();
		liveSessions.set(channel, counts);
	}
	counts.set(capability, (counts.get(capability) ?? 0) + 1);
	let left = false;
	return () => {
		if (left) return;
		left = true;
		const now = (counts.get(capability) ?? 1) - 1;
		if (now <= 0) counts.delete(capability);
		else counts.set(capability, now);
	};
}

function hasLiveSession(channel: object, capability: string): boolean {
	return (liveSessions.get(channel)?.get(capability) ?? 0) > 0;
}

/**
 * Ask the host for a camera or microphone port and handle what it sends.
 *
 * It calls `devices.open` and returns once the host has answered (`prompt` or
 * `acquiring`; the answer never waits for the person). The port arrives later
 * with the `devices.opened` event: wait for `session.ready`, or just register
 * handlers with `session.on` and they start receiving when it does. If the
 * host opens the capability again, the new port replaces the old one.
 *
 * The host's refusals to the request itself (`scope_denied`,
 * `permission_revoked`, `capability_unsupported`, ...) reject this call with
 * the host's own error. Refusals that come as events reject `session.ready`.
 */
export async function openContactless<C extends PortCapability>(
	channel: DeviceChannel,
	options: OpenContactlessOptions<C>,
): Promise<ContactlessSession<C>> {
	const { capability } = options;
	if (options.metrics === undefined && options.groups === undefined) {
		throw new ContactlessError(
			"invalid_argument",
			"name metrics, groups, or both",
		);
	}
	const handlers = new Map<string, Set<AnyHandler>>();
	const stateListeners = new Set<(state: DeviceStateInfo) => void>();
	let info: PortInfo | null = null;
	let port: { close(): void } | null = null;
	let detach: () => void = () => undefined;
	let deviceState = "prompt";
	let closed = false;
	let settled = false;
	// True from a denied, unavailable, stopped or revoked state until the host
	// starts again with a state of its own. A port that arrives meanwhile is
	// one nobody asked for: it is closed, never listened to.
	let refused = false;
	let resolveReady: (info: PortInfo) => void = () => undefined;
	let rejectReady: (error: ContactlessError) => void = () => undefined;
	const ready = new Promise<PortInfo>((resolve, reject) => {
		resolveReady = resolve;
		rejectReady = reject;
	});
	// A caller that only registers handlers must not see an unhandled rejection.
	ready.catch(() => undefined);
	const fail = (error: ContactlessError) => {
		if (settled) return;
		settled = true;
		rejectReady(error);
	};

	const dispatcher: Record<string, AnyHandler> = {};
	for (const type of PORT_MESSAGE_TYPES[capability]) {
		dispatcher[type] = (message) => {
			for (const handler of [...(handlers.get(type) ?? [])]) {
				try {
					handler(message);
				} catch {
					// An app handler's error must not break the stream.
				}
			}
		};
	}

	const dropPort = () => {
		detach();
		detach = () => undefined;
		try {
			port?.close();
		} catch {
			// Already closed.
		}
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

	const onEvent = (event: DeviceEvent) => {
		if (event.data.capability !== capability) {
			// Not this session's port. Leave it to the session that owns that
			// capability, but if none is live, nobody will ever read it: close it.
			if (
				event.event === "devices.opened" &&
				!hasLiveSession(channel, event.data.capability)
			) {
				closeQuietly(event.port);
			}
			return;
		}
		if (closed) {
			// A port that arrives after close (an event the fan-out had already
			// copied to this listener) is never listened to; close it.
			if (event.event === "devices.opened") closeQuietly(event.port);
			return;
		}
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
						new ContactlessError(
							code ?? fallback,
							`the host reported ${state}`,
							detail,
						),
					);
				} else if (state === "stopped") {
					dropPort();
					fail(
						new ContactlessError(
							"disposed",
							"the device stopped before it opened",
						),
					);
				}
				return;
			}
			case "devices.revoked": {
				refused = true;
				deviceState = "revoked";
				dropPort();
				notify({ state: "revoked", code: "permission_revoked" });
				fail(
					new ContactlessError("permission_revoked", "the grant was revoked"),
				);
				return;
			}
			case "devices.opened": {
				if (refused) {
					closeQuietly(event.port);
					return;
				}
				const { kitProtocol } = event.data;
				if (
					kitProtocol.name !== KIT_NAME ||
					kitProtocol.version !== KIT_VERSION
				) {
					// A port this client cannot read: close it, never listen to it.
					closeQuietly(event.port);
					fail(
						new ContactlessError(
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
				port = event.port;
				info = next;
				detach = subscribeContactlessPort(
					event.port as unknown as PortLike,
					capability,
					dispatcher as unknown as Handlers<C>,
				);
				if (!settled) {
					settled = true;
					resolveReady(next);
				}
				return;
			}
		}
	};

	// Listen before asking, so no event between the answer and now is missed.
	const leaveSession = enterSession(channel, capability);
	const channelUnsubscribe = channel.onEvent(onEvent);
	const unsubscribe = () => {
		channelUnsubscribe();
		leaveSession();
	};
	try {
		const request: DevicesOpenParams = { capability };
		if (options.metrics !== undefined) request.metrics = [...options.metrics];
		if (options.groups !== undefined) request.groups = [...options.groups];
		if (options.features !== undefined)
			request.features = [...options.features];
		if (options.intent !== undefined) request.intent = options.intent;
		if (options.durationS !== undefined) request.durationS = options.durationS;
		if (options.hints !== undefined) request.hints = { ...options.hints };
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
			set.add(handler as unknown as AnyHandler);
			return () => {
				set?.delete(handler as unknown as AnyHandler);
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
			fail(new ContactlessError("disposed", "the session was closed"));
		},
	};
}

export interface LoadCatalogOptions {
	/** Keep only the entries a capability's port carries. */
	capability?: CatalogCapability;
	/** Entries per page, up to `MAX_CATALOG_LIMIT`. */
	pageSize?: number;
	/** Stop with an error after this many pages (default 100). */
	maxPages?: number;
}

export interface LoadedCatalog {
	metrics: CatalogMetric[];
	features: CatalogFeature[];
}

/**
 * Read the host's whole catalog, page by page. Entries this client cannot read
 * are skipped by the page reader; a page that is not a catalog page at all
 * rejects with `invalid_message`, and a cursor the host repeats rejects too, so
 * a broken host cannot hold the app in a loop.
 */
export async function loadCatalog(
	channel: DeviceChannel,
	options: LoadCatalogOptions = {},
): Promise<LoadedCatalog> {
	const limit = clampCatalogLimit(options.pageSize ?? MAX_CATALOG_LIMIT);
	const maxPages = options.maxPages ?? 100;
	const metrics: CatalogMetric[] = [];
	const features: CatalogFeature[] = [];
	const seen = new Set<string>();
	let cursor: string | undefined;
	for (let page = 0; page < maxPages; page++) {
		const raw = await channel.catalog(
			cursor === undefined ? { limit } : { limit, cursor },
		);
		const parsed = parseCatalogPage(raw);
		if (!parsed) {
			throw new ContactlessError(
				"invalid_message",
				"the host sent a bad catalog page",
			);
		}
		metrics.push(...parsed.metrics);
		features.push(...parsed.features);
		if (!parsed.nextCursor) {
			const wanted = options.capability;
			return wanted === undefined
				? { metrics, features }
				: {
						metrics: metrics.filter((m) => m.capability === wanted),
						features: features.filter((f) => f.capability === wanted),
					};
		}
		if (seen.has(parsed.nextCursor)) {
			throw new ContactlessError(
				"invalid_message",
				"the host repeated a catalog cursor",
			);
		}
		seen.add(parsed.nextCursor);
		cursor = parsed.nextCursor;
	}
	throw new ContactlessError(
		"invalid_message",
		`the catalog is longer than ${maxPages} pages`,
	);
}
