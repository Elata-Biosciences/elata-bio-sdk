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

export interface DevTargetOptions {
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
}

type Row = RecordV1 & { appId: string; seq: number };

export function createDevTarget(options: DevTargetOptions = {}): DevTarget {
	const faults = options.faults ?? {};
	const sync = options.sync ?? { state: "unavailable" };
	const now = options.now ?? (() => Date.now());
	const rows: Row[] = [];
	const reports = new Map<string, MetricObservationV1>();
	let seq = 0;
	let lastMs = 0;
	/** Strictly increasing, so `since` and list order hold even within one millisecond. */
	const tick = () => {
		lastMs = Math.max(lastMs + 1, now());
		return lastMs;
	};

	return {
		identityValues: options.identityValues ?? [],
		records: (appId) => rows.filter((r) => r.appId === appId).map(strip),
		reportedObservations: (appId) =>
			[...reports.values()]
				.filter((o) => o.provenance.configId === appId)
				.map((o) => structuredClone(o)),
		connect({ manifest, appId }) {
			let version: number | null = null;
			let dead = false;
			let listener: ((frame: unknown) => void) | null = null;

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
				},
			};
			return transport;
		},
	};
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
