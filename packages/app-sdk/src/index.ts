// @elata-biosciences/app-sdk: main API (capability checks, sync status, app
// reports, standalone fallback).
//
// Layer: main. May import: protocol, sessions, analytics, storage, score.
//
//   const app = await connect({ manifest });
//   const notes = app.storage.collection<{ text: string }>("notes");
//   await notes.put("n1", { text: "hello" });
//   if (app.can("observations.report"))
//     await app.observations.report([{ id: "s1", metricId: "affect.calm", value: 0.7, ... }]);
//
// The app never sees who the person is: no wallet, account or key. On the
// platform the host decides what the app may do, from the manifest it holds;
// outside it (`mode: "standalone"`) records stay in this browser and reports
// go nowhere.
import {
	PROTOCOL_LIMITS,
	ProtocolError,
	captureAppInitPort,
	createEventFanout,
	createProtocolClient,
	portTransport,
} from "./protocol/index";
import type {
	AppManifestV1,
	AppObservationInputV1,
	CatalogListParams,
	CatalogListResultV1,
	ClientEvent,
	CollectionDeclarationV1,
	DevicesOpenParams,
	DevicesOpenResultV1,
	EventClaim,
	HandshakeMessageTarget,
	ManifestScope,
	ProtocolClient,
	ReportDeclarationV1,
	ReportResultV1,
	SyncStatusV1,
} from "./protocol/index";
import { createAppStorage, hostBackend, localBackend } from "./storage/index";
import type { AppStorage, KeyValueStore } from "./storage/index";

export type {
	AppStorage,
	Collection,
	StoredItem,
} from "./storage/index";
export type {
	AppManifestV1,
	AppObservationInputV1,
	JsonValue,
	SyncStatusV1,
} from "./protocol/index";
export type {
	CatalogListParams,
	CatalogListResultV1,
	ClientEvent,
	DevicesOpenParams,
	DevicesOpenResultV1,
	EventClaim,
	DevicesOpenedClientEvent,
} from "./protocol/index";
export { ProtocolError } from "./protocol/index";

/** The host events about devices, as the app receives them. */
export type DeviceEvent = Extract<
	ClientEvent,
	{ event: "devices.state" | "devices.opened" | "devices.revoked" }
>;

/**
 * How an app asks the host for sensors and the catalog that describes their
 * metrics. A kit such as `contactlesskit` builds on this; apps rarely call it
 * directly. Outside the platform (`mode: "standalone"`) every call rejects with
 * `capability_unsupported` and no event ever arrives.
 */
export interface DeviceChannel {
	/**
	 * Asks for a sensor port. The answer comes at once and never waits for the
	 * person; the outcome arrives through {@link DeviceChannel.onEvent}
	 * (`devices.state`, then `devices.opened` with the port).
	 */
	open(params: DevicesOpenParams): Promise<DevicesOpenResultV1>;
	/** One page of the host's catalog of metrics and feature kinds. */
	catalog(params?: CatalogListParams): Promise<CatalogListResultV1>;
	/**
	 * Device events. Events that arrived before the first listener registered
	 * are delivered to it when it registers. A `devices.opened` event carries
	 * its `port`. Every listener receives the same event and the same port. A
	 * listener that is not the port's owner (another capability, or a session
	 * that is over) returns `false`; any other return value, including nothing,
	 * means it took the port and reads it. The fan-out closes the port itself
	 * when no listener is registered or every listener returned `false`, so a
	 * listener never closes a port some other listener may be reading.
	 */
	onEvent(listener: (event: DeviceEvent) => EventClaim): () => void;
}

/**
 * What the host serves of its metric catalog to this app: only the entries in
 * the groups the app's manifest asked for, and never a host-only group. The
 * host filters; an app learns here which readings it may ask `devices.open`
 * for. Outside the platform (`mode: "standalone"`) `list` rejects with
 * `capability_unsupported`.
 */
export interface CatalogChannel {
	/** One page of the catalog; pass `nextCursor` back as `cursor` for the next. */
	list(params?: CatalogListParams): Promise<CatalogListResultV1>;
}

export const SDK_VERSION = "0.0.0";

export interface ConnectOptions {
	/**
	 * The app's manifest. On the platform the host's copy governs and this is
	 * ignored; in standalone mode it says which collections exist.
	 */
	manifest?: AppManifestV1;
	/**
	 * How long to wait for the host when the app is framed. Default: the
	 * protocol's handshake timeout (5 s).
	 */
	timeoutMs?: number;
	/**
	 * What to do with no host: `"local"` (the default) keeps records in this
	 * browser's `localStorage`, `"memory"` keeps them for this page only, and
	 * `false` makes `connect` fail instead.
	 */
	standalone?: "local" | "memory" | false;
	/** For tests and embedding: where the host's init arrives (default: `window`). */
	target?: HandshakeMessageTarget;
	/** For tests: whether the app counts as framed (default: `window.parent !== window`). */
	framed?: boolean;
}

export interface ElataApp {
	/** `platform` when a host answered, `standalone` otherwise. */
	readonly mode: "platform" | "standalone";
	readonly scopes: readonly ManifestScope[];
	/** Whether the host granted a scope. */
	can(scope: ManifestScope): boolean;
	readonly storage: AppStorage;
	readonly sync: {
		/** The last state the host reported. */
		readonly current: SyncStatusV1;
		status(): Promise<SyncStatusV1>;
		/** Asks the platform to offer the person cross-device sync for this app (needs `sync.request`). */
		request(): Promise<SyncStatusV1>;
		/** Called when the host reports a new state; returns the unsubscribe. */
		onChange(listener: (status: SyncStatusV1) => void): () => void;
	};
	/** Sensors and the catalog; see {@link DeviceChannel}. */
	readonly devices: DeviceChannel;
	/** The readings this app may ask for; see {@link CatalogChannel}. */
	readonly catalog: CatalogChannel;
	readonly observations: {
		/** The metrics this app may report. */
		readonly declared: readonly ReportDeclarationV1[];
		/**
		 * Reports values; the platform stores them labeled as this app's.
		 * Standalone, nothing is stored and `accepted` is 0.
		 */
		report(values: AppObservationInputV1[]): Promise<ReportResultV1>;
	};
	close(): void;
}

function isFramed(): boolean {
	const w = (globalThis as { window?: { parent?: unknown } }).window;
	try {
		return !!w && w.parent !== undefined && w.parent !== w;
	} catch {
		// A cross-origin parent can throw on access; that is still a frame.
		return true;
	}
}

function browserStore(): KeyValueStore | null {
	try {
		return (
			(globalThis as { localStorage?: KeyValueStore }).localStorage ?? null
		);
	} catch {
		return null;
	}
}

export async function connect(options: ConnectOptions = {}): Promise<ElataApp> {
	const framed = options.framed ?? isFramed();
	const standalone = options.standalone ?? "local";
	if (framed) {
		try {
			const port = await captureAppInitPort({
				target: options.target,
				timeoutMs: options.timeoutMs ?? PROTOCOL_LIMITS.handshakeTimeoutMs,
			});
			const client = createProtocolClient(portTransport(port), {
				sdkVersion: SDK_VERSION,
			});
			return await platformApp(client);
		} catch (error) {
			const noHost =
				error instanceof ProtocolError && error.code === "handshake_timeout";
			if (!noHost || standalone === false) throw error;
		}
	} else if (standalone === false) {
		throw new ProtocolError(
			"handshake_timeout",
			"not running inside the platform",
		);
	}
	return standaloneApp(options.manifest, standalone === "local");
}

/** Wraps a client whose port is already open (also used by `app-sdk/dev`). */
export async function platformApp(client: ProtocolClient): Promise<ElataApp> {
	const hello = await client.hello();
	let current = hello.sync;
	const listeners = new Set<(status: SyncStatusV1) => void>();
	const update = (status: SyncStatusV1) => {
		current = status;
		for (const fn of listeners) fn(status);
	};
	const deviceEvents = createEventFanout<DeviceEvent>((event) => {
		if (event.event === "devices.opened") event.port.close();
	});
	client.onEvent((event) => {
		if (event.event === "sync.status") update(event.data);
		else deviceEvents.push(event);
	});
	const declared = hello.reports ?? [];
	return {
		mode: "platform",
		scopes: hello.scopes,
		can: (scope) => hello.scopes.includes(scope),
		storage: createAppStorage(hostBackend(client), hello.collections),
		sync: {
			get current() {
				return current;
			},
			status: async () => {
				const s = await client.request("sync.status", {});
				update(s);
				return s;
			},
			request: async () => {
				const s = await client.request("sync.request", {});
				update(s);
				return s;
			},
			onChange(listener) {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
		},
		devices: {
			open: (params) => client.request("devices.open", params),
			catalog: (params = {}) => client.request("catalog.list", params),
			onEvent: (listener) => deviceEvents.subscribe(listener),
		},
		catalog: {
			list: (params = {}) => client.request("catalog.list", params),
		},
		observations: {
			declared,
			report: (values) =>
				client.request("observations.report", { observations: values }),
		},
		close: () => {
			deviceEvents.close();
			client.close();
		},
	};
}

function standaloneApp(
	manifest: AppManifestV1 | undefined,
	persist: boolean,
): ElataApp {
	const collections: CollectionDeclarationV1[] = manifest?.collections ?? [];
	const unavailable: SyncStatusV1 = { state: "unavailable" };
	const scopes = manifest?.scopes ?? [];
	return {
		mode: "standalone",
		scopes,
		can: (scope) => scopes.includes(scope),
		storage: createAppStorage(
			localBackend({ store: persist ? browserStore() : null }),
			collections,
		),
		sync: {
			current: unavailable,
			status: async () => unavailable,
			request: async () => unavailable,
			onChange: () => () => undefined,
		},
		devices: {
			open: () =>
				Promise.reject(
					new ProtocolError(
						"capability_unsupported",
						"no host: sensors are only available inside the platform",
					),
				),
			catalog: () =>
				Promise.reject(
					new ProtocolError(
						"capability_unsupported",
						"no host: the catalog is only available inside the platform",
					),
				),
			onEvent: () => () => undefined,
		},
		catalog: {
			list: () =>
				Promise.reject(
					new ProtocolError(
						"capability_unsupported",
						"no host: the catalog is only available inside the platform",
					),
				),
		},
		observations: {
			declared: manifest?.reports ?? [],
			report: async () => ({ accepted: 0 }),
		},
		close: () => undefined,
	};
}
