/**
 * An in-memory host that speaks the app protocol, for building and testing
 * apps without the Elata platform. It applies the platform broker's rules
 * (manifest scopes and collections, data classes, the public-class check,
 * size limits, app isolation, app reports labeled by the host) and passes the
 * same conformance suite, so an app that works here works on the platform.
 *
 * It keeps nothing after the page closes, holds no keys and never syncs.
 */
import {
	PROTOCOL_LIMITS,
	isSensorCapability,
	sensorScope,
	appReportedObservation,
	jsonByteLength,
	negotiateProtocolVersion,
	parseClientRequest,
	publicDataIssues,
} from "../protocol/index";
import type {
	AppManifestV1,
	ClientRequest,
	ConformanceTarget,
	ConformanceTransport,
	DevicesOpenParams,
	DevicesOpenedEventData,
	HostEvent,
	HostResponse,
	MetricObservationV1,
	ProtocolErrorCode,
	RecordV1,
	SyncStatusV1,
} from "../protocol/index";

/**
 * Rules the dev host can be told to break, one at a time, so a conformance
 * suite can prove it notices. For testing the suite only; never set in an app.
 */
export interface DevHostFaults {
	skipReadyCheck: boolean;
	skipScopeCheck: boolean;
	skipClassCheck: boolean;
	duplicatePuts: boolean;
	shareAcrossApps: boolean;
	skipSizeLimit: boolean;
	strictDelete: boolean;
	brokenCursor: boolean;
	wideClear: boolean;
	wrongIds: boolean;
	dieOnGarbage: boolean;
	skipPublicCheck: boolean;
	leakIdentity: boolean;
	/** Accept reports for metrics the manifest does not declare. */
	skipReportCheck: boolean;
	/** File reports under a source the app could pick. */
	forgeReportSource: boolean;
}

/**
 * A device session the dev host opened for an app: the host's end of the port
 * and what the app was granted. The host side drives it, for example with
 * `createPortSender` from `@elata-biosciences/contactlesskit/host`, which
 * posts the kit's messages on `port`.
 */
export interface DevDeviceSession {
	readonly appId: string;
	readonly capability: string;
	/** Every metric id the app was granted: the ones it named, and every metric of the groups it named. */
	readonly metrics: readonly string[];
	readonly groups: readonly string[];
	readonly features: readonly string[];
	readonly intent: string | undefined;
	readonly hints: Readonly<Record<string, string | number | boolean>>;
	/** The host's end of the port; post kit messages here. */
	readonly port: MessagePort;
	/** Tell the app a state change (`devices.state`). */
	setState(state: string, extra?: { code?: string; detail?: string }): void;
	/**
	 * The person took the grant back: `devices.revoked`, then the port closes.
	 * Give `groups` to say which groups were switched off.
	 */
	revoke(groups?: readonly string[]): void;
	/** Closes the port without an event, as when the app tab goes away. */
	close(): void;
}

export interface DevDevicesOptions {
	/**
	 * The catalog the dev host serves with `catalog.list`. Entries are served as
	 * given: the dev host reads only `id`, `group`, `capability` and `kind`, so
	 * the same catalog the real host serves works here.
	 */
	catalog: { metrics: readonly unknown[]; features?: readonly unknown[] };
	/** Groups the host keeps for itself: not listed, never granted. Default `["host-diagnostics"]`. */
	hostOnlyGroups?: readonly string[];
	/** Intent words the host knows. Default `["spot", "monitor"]`. */
	intents?: readonly string[];
	/**
	 * The kit protocol every port speaks. Default: `elata.devices` at 1 for
	 * `headband` and `body-sensor`, `elata.contactless` at 1 for the rest.
	 */
	kitProtocol?: { name: string; version: number };
	/**
	 * Capabilities whose port waits for the person, as a headband does after a
	 * page load: the browser forgets the pairing, so the person clicks Connect
	 * in the host's sheet again. `devices.open` answers `acquiring`, the app
	 * gets `devices.state` `acquiring`, and the port arrives only when
	 * `DevTarget.connectDevice` is called. Default: none, every port arrives at
	 * once.
	 */
	connectByClick?: readonly string[];
	/** Called once the port is delivered; drive it from here. */
	onOpen?(session: DevDeviceSession): void;
}

export interface DevTargetOptions {
	/** Simulate the host's sensors. Without it the dev host answers `capability_unsupported`. */
	devices?: DevDevicesOptions;
	/** The sync state the host reports. Default `unavailable`: the dev host never syncs. */
	sync?: SyncStatusV1;
	/** Identity values the host pretends to hold, for the conformance identity check. */
	identityValues?: readonly string[];
	/** Clock for `updatedAtMs`; default `Date.now`. */
	now?: () => number;
	faults?: Partial<DevHostFaults>;
}

export interface DevTarget extends ConformanceTarget {
	/** Every record one app stored. */
	records(appId: string): RecordV1[];
	reportedObservations(appId: string): MetricObservationV1[];
	/** The device sessions currently open for one app. */
	deviceSessions(appId: string): DevDeviceSession[];
	/**
	 * The person clicks Connect for a capability listed in `connectByClick`:
	 * the waiting `devices.open` gets its port. False when nothing waits.
	 */
	connectDevice(appId: string, capability: string): boolean;
}

type Row = RecordV1 & { appId: string; seq: number };

export function createDevTarget(options: DevTargetOptions = {}): DevTarget {
	const faults = options.faults ?? {};
	const sync = options.sync ?? { state: "unavailable" };
	const now = options.now ?? (() => Date.now());
	const rows: Row[] = [];
	const reports = new Map<string, MetricObservationV1>();
	const sessions = new Map<string, Map<string, DevSession>>();
	/** Opens waiting for the person's click, by app and capability. */
	const waiting = new Map<
		string,
		Map<string, { deliver(): void; cancel(): void }>
	>();
	let seq = 0;
	let lastMs = 0;
	let portCount = 0;
	/** Strictly increasing, so `since` and list order hold even within one millisecond. */
	const tick = () => {
		lastMs = Math.max(lastMs + 1, now());
		return lastMs;
	};

	return {
		identityValues: options.identityValues ?? [],
		records: (appId) => rows.filter((r) => r.appId === appId).map(strip),
		deviceSessions: (id) => [...(sessions.get(id)?.values() ?? [])],
		connectDevice(appId, capability) {
			const pending = waiting.get(appId)?.get(capability);
			if (!pending) return false;
			waiting.get(appId)?.delete(capability);
			pending.deliver();
			return true;
		},
		reportedObservations: (appId) =>
			[...reports.values()]
				.filter((o) => o.provenance.configId === appId)
				.map((o) => structuredClone(o)),
		connect({ manifest, appId }) {
			let version: number | null = null;
			let dead = false;
			let listener:
				| ((frame: unknown, ports?: readonly MessagePort[]) => void)
				| null = null;
			const mine = () => {
				let m = sessions.get(appId);
				if (!m) {
					m = new Map();
					sessions.set(appId, m);
				}
				return m;
			};
			const emit = (event: HostEvent, ports?: readonly MessagePort[]) =>
				queueMicrotask(() =>
					ports ? listener?.(event, ports) : listener?.(event),
				);

			const respond = (response: HostResponse) => {
				const out = faults.wrongIds
					? { ...response, id: `${response.id}x` }
					: response;
				queueMicrotask(() => listener?.(out));
			};
			const fail = (id: string, code: ProtocolErrorCode) =>
				respond({ id, ok: false, error: { code } });

			const visible = (row: Row) =>
				faults.shareAcrossApps || row.appId === appId;

			const openDevice = (
				id: string,
				dev: DevDevicesOptions,
				params: DevicesOpenParams,
				capability: string,
				granted: Granted,
			) => {
				// A second open of the same capability replaces the first port.
				mine().get(capability)?.close();
				waiting.get(appId)?.get(capability)?.cancel();
				waiting.get(appId)?.delete(capability);
				const channel = new MessageChannel();
				const hostPort = channel.port1;
				const session: DevSession = {
					appId,
					capability,
					metrics: granted.metrics,
					groups: granted.groups,
					features: granted.features,
					intent: params.intent,
					hints: { ...(params.hints ?? {}) },
					port: hostPort,
					setState: (state, extra) =>
						emit({
							event: "devices.state",
							data: { capability, state, ...extra },
						}),
					revoke(groups) {
						if (mine().get(capability) !== session) return;
						mine().delete(capability);
						emit({
							event: "devices.revoked",
							data: groups
								? { capability, groups: [...groups] }
								: { capability },
						});
						hostPort.close();
					},
					close() {
						if (mine().get(capability) === session) mine().delete(capability);
						hostPort.close();
					},
				};
				respond({ id, ok: true, result: { state: "acquiring" } });
				const deliver = () => {
					mine().set(capability, session);
					const data: DevicesOpenedEventData = {
						capability,
						portId: `dev-port-${++portCount}`,
						kitProtocol: dev.kitProtocol ?? defaultKitProtocol(capability),
						t0EpochMs: now(),
						tzOffsetMinutes: -new Date().getTimezoneOffset(),
						groups: [...granted.groups],
					};
					emit({ event: "devices.opened", data }, [channel.port2]);
					session.setState("running");
					queueMicrotask(() => dev.onOpen?.(session));
				};
				if (!dev.connectByClick?.includes(capability)) return deliver();
				let mineWaiting = waiting.get(appId);
				if (!mineWaiting) {
					mineWaiting = new Map();
					waiting.set(appId, mineWaiting);
				}
				mineWaiting.set(capability, {
					deliver,
					cancel() {
						channel.port1.close();
						channel.port2.close();
					},
				});
				session.setState("acquiring");
			};

			const serve = (request: ClientRequest, m: AppManifestV1) => {
				const { id } = request;
				const scoped = (scope: string) =>
					faults.skipScopeCheck || m.scopes.includes(scope as never);
				const declared = (name: string) =>
					m.collections.find((c) => c.name === name);
				const allowed = (name: string) =>
					faults.skipScopeCheck || (scoped("records") && !!declared(name));

				switch (request.op) {
					case "hello": {
						const v = negotiateProtocolVersion(
							request.params.versions,
							m.protocol.versions,
						);
						if (v === null) return fail(id, "protocol_mismatch");
						version = v;
						return respond({
							id,
							ok: true,
							result: {
								v,
								scopes: [...m.scopes],
								collections: m.collections.map((c) => ({ ...c })),
								reports: (m.reports ?? []).map((d) => ({ ...d })),
								...(m.sensors
									? {
											sensors: m.sensors.map((x) => ({
												...x,
												groups: [...x.groups],
												...(x.features ? { features: [...x.features] } : {}),
											})),
										}
									: {}),
								sync,
								...(faults.leakIdentity && options.identityValues?.[1]
									? { account: options.identityValues[1] }
									: {}),
							},
						});
					}
					case "records.put": {
						const { record } = request.params;
						const decl = declared(record.collection);
						if (!allowed(record.collection)) return fail(id, "scope_denied");
						if (
							decl &&
							decl.dataClass !== record.dataClass &&
							!faults.skipClassCheck
						)
							return fail(id, "class_not_allowed");
						if (
							record.dataClass === "public" &&
							!faults.skipPublicCheck &&
							publicDataIssues(record.data).length > 0
						)
							return fail(id, "class_not_allowed");
						if (
							!faults.skipSizeLimit &&
							jsonByteLength(record.data) > PROTOCOL_LIMITS.maxRecordBytes
						)
							return fail(id, "payload_too_large");
						const stored: Row = {
							schema: "elata.record/v1",
							collection: record.collection,
							id: record.id,
							dataClass: record.dataClass,
							data: structuredClone(record.data),
							updatedAtMs: tick(),
							appId,
							seq: ++seq,
						};
						const at = rows.findIndex(
							(r) =>
								r.appId === appId &&
								r.collection === record.collection &&
								r.id === record.id,
						);
						if (at >= 0 && !faults.duplicatePuts) rows.splice(at, 1);
						rows.push(stored);
						return respond({ id, ok: true, result: strip(stored) });
					}
					case "records.get": {
						const { collection, id: rowId } = request.params;
						if (!allowed(collection)) return fail(id, "scope_denied");
						const found = rows
							.filter(visible)
							.filter((r) => r.collection === collection && r.id === rowId)
							.pop();
						return respond({
							id,
							ok: true,
							result: { record: found ? strip(found) : null },
						});
					}
					case "records.list": {
						const { collection, since, limit, cursor } = request.params;
						if (!allowed(collection)) return fail(id, "scope_denied");
						const all = rows
							.filter(visible)
							.filter((r) => r.collection === collection)
							.filter((r) => since === undefined || r.updatedAtMs >= since)
							.sort((a, b) => a.updatedAtMs - b.updatedAtMs || a.seq - b.seq);
						const start =
							cursor && !faults.brokenCursor ? Number.parseInt(cursor, 10) : 0;
						const size = limit ?? PROTOCOL_LIMITS.defaultListLimit;
						const page = all.slice(start, start + size);
						const next =
							start + size < all.length ? String(start + size) : null;
						return respond({
							id,
							ok: true,
							result: { records: page.map(strip), cursor: next },
						});
					}
					case "records.delete": {
						const { collection, id: rowId } = request.params;
						if (!allowed(collection)) return fail(id, "scope_denied");
						const before = rows.length;
						for (let i = rows.length - 1; i >= 0; i--) {
							const r = rows[i];
							if (
								r &&
								r.appId === appId &&
								r.collection === collection &&
								r.id === rowId
							)
								rows.splice(i, 1);
						}
						const deleted = rows.length < before;
						if (!deleted && faults.strictDelete) return fail(id, "not_found");
						return respond({ id, ok: true, result: { deleted } });
					}
					case "records.clear": {
						const { collection } = request.params;
						if (!allowed(collection)) return fail(id, "scope_denied");
						for (let i = rows.length - 1; i >= 0; i--) {
							const r = rows[i];
							if (
								r &&
								r.appId === appId &&
								(faults.wideClear || r.collection === collection)
							)
								rows.splice(i, 1);
						}
						return respond({ id, ok: true, result: {} });
					}
					case "sync.status":
						return respond({ id, ok: true, result: sync });
					case "sync.request":
						if (!scoped("sync.request")) return fail(id, "scope_denied");
						return respond({ id, ok: true, result: sync });
					case "catalog.list": {
						const dev = options.devices;
						if (!dev) return fail(id, "capability_unsupported");
						const hostOnly = hostOnlyOf(dev);
						const metrics = dev.catalog.metrics.filter(
							(e) => !hostOnly.has(entryGroup(e)),
						);
						const features = (dev.catalog.features ?? []).filter(
							(e) => !hostOnly.has(entryGroup(e)),
						);
						const total = metrics.length + features.length;
						const start = request.params.cursor
							? Number.parseInt(request.params.cursor, 10)
							: 0;
						if (!Number.isInteger(start) || start < 0 || start > total)
							return fail(id, "invalid_message");
						const end = Math.min(
							total,
							start + (request.params.limit ?? DEV_CATALOG_PAGE),
						);
						// One cursor runs over metrics, then features.
						return respond({
							id,
							ok: true,
							result: {
								metrics: metrics.slice(start, end),
								features: features.slice(
									Math.max(0, start - metrics.length),
									Math.max(0, end - metrics.length),
								),
								...(end < total ? { nextCursor: String(end) } : {}),
							},
						});
					}
					case "devices.open": {
						const dev = options.devices;
						const params = request.params;
						if (!dev || !isSensorCapability(params.capability))
							return fail(id, "capability_unsupported");
						const capability = params.capability;
						if (!scoped(sensorScope(capability)))
							return fail(id, "scope_denied");
						const decl = m.sensors?.find((x) => x.capability === capability);
						if (!decl && !faults.skipScopeCheck)
							return fail(id, "scope_denied");
						const intents = dev.intents ?? DEV_INTENTS;
						if (params.intent !== undefined && !intents.includes(params.intent))
							return respond({
								id,
								ok: false,
								error: { code: "capability_unsupported", detail: "intent" },
							});
						const granted = grantFor(dev, params, decl, capability);
						if (typeof granted === "string") return fail(id, granted);
						return openDevice(id, dev, params, capability, granted);
					}
					case "observations.report": {
						if (!scoped("observations.report")) return fail(id, "scope_denied");
						const { observations } = request.params;
						const declarations = new Map(
							(m.reports ?? []).map((d) => [d.metricId, d]),
						);
						if (
							!faults.skipReportCheck &&
							observations.some((o) => !declarations.has(o.metricId))
						)
							return fail(id, "scope_denied");
						const at = tick();
						for (const input of observations) {
							const decl = declarations.get(input.metricId) ?? {
								metricId: input.metricId,
								unit: null,
							};
							const stored = appReportedObservation(appId, input, decl, at);
							if (faults.forgeReportSource) stored.source = { kind: "camera" };
							reports.set(stored.observationId, stored);
						}
						return respond({
							id,
							ok: true,
							result: { accepted: observations.length },
						});
					}
				}
			};

			const transport: ConformanceTransport = {
				send(frame) {
					if (dead) return;
					const parsed = parseClientRequest(
						frame,
						faults.skipReadyCheck ? (version ?? 1) : version,
					);
					if (!parsed.ok) {
						if (parsed.id === null) {
							if (faults.dieOnGarbage) dead = true;
							return;
						}
						return fail(parsed.id, parsed.code);
					}
					serve(parsed.request, manifest);
				},
				receive(fn) {
					listener = fn;
				},
				close() {
					listener = null;
					// A reload ends the page: a port still waiting for the click never comes.
					for (const pending of waiting.get(appId)?.values() ?? [])
						pending.cancel();
					waiting.delete(appId);
				},
			};
			return transport;
		},
	};
}

type DevSession = {
	-readonly [K in keyof DevDeviceSession]: DevDeviceSession[K];
};

const DEV_CATALOG_PAGE = 100;

/** The port protocol each capability's kit reads. */
function defaultKitProtocol(capability: string): {
	name: string;
	version: number;
} {
	return capability === "headband" || capability === "body-sensor"
		? { name: "elata.devices", version: 1 }
		: { name: "elata.contactless", version: 1 };
}
const DEV_INTENTS: readonly string[] = ["spot", "monitor"];

const hostOnlyOf = (dev: DevDevicesOptions): ReadonlySet<string> =>
	new Set(dev.hostOnlyGroups ?? ["host-diagnostics"]);

function field(entry: unknown, key: string): string {
	const v = (entry as Record<string, unknown> | null)?.[key];
	return typeof v === "string" ? v : "";
}
const entryGroup = (e: unknown) => field(e, "group");

interface Granted {
	metrics: string[];
	groups: string[];
	features: string[];
}

/**
 * What a `devices.open` is granted: the groups and metrics it named, kept
 * inside the manifest's `sensors` entry and the sensor's own catalog entries,
 * or the error code that refuses it. The dev host grants everything inside
 * that fence at once; the real host asks the person first.
 */
function grantFor(
	dev: DevDevicesOptions,
	params: DevicesOpenParams,
	decl: AppManifestV1["sensors"] extends (infer T)[] | undefined
		? T | undefined
		: never,
	capability: string,
): Granted | ProtocolErrorCode {
	const hostOnly = hostOnlyOf(dev);
	const allowedGroups = new Set(decl?.groups ?? []);
	const allowedFeatures = new Set(decl?.features ?? []);
	const mine = dev.catalog.metrics.filter(
		(e) =>
			field(e, "capability") === capability && !hostOnly.has(entryGroup(e)),
	);
	const byId = new Map(mine.map((e) => [field(e, "id"), e]));
	const groups = params.groups ?? [];
	if (groups.some((g) => !allowedGroups.has(g) || hostOnly.has(g)))
		return "scope_denied";
	const features = params.features ?? [];
	if (features.some((k) => !allowedFeatures.has(k))) return "scope_denied";
	const ids = new Set<string>();
	for (const id of params.metrics ?? []) {
		const entry = byId.get(id);
		if (!entry) return "not_found";
		if (!allowedGroups.has(entryGroup(entry))) return "scope_denied";
		ids.add(id);
	}
	for (const g of groups)
		for (const e of mine) if (entryGroup(e) === g) ids.add(field(e, "id"));
	return { metrics: [...ids], groups: [...groups], features: [...features] };
}

function strip(row: Row): RecordV1 {
	return {
		schema: row.schema,
		collection: row.collection,
		id: row.id,
		dataClass: row.dataClass,
		data: structuredClone(row.data),
		updatedAtMs: row.updatedAtMs,
	};
}
