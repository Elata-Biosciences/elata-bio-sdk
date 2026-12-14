import { isRecordDataClass } from "./dataClasses";
/**
 * Messages over the app port. After the handshake (see `handshake.ts`) every
 * frame is a request from the app, a response from the host, or an event from
 * the host.
 *
 *   request   { v, id, op, params }          (hello carries no v)
 *   response  { id, ok: true, result }  |  { id, ok: false, error: { code, message? } }
 *   event     { event, data }
 *
 * The first request is `hello`, which settles the version. Every later request
 * carries that version as `v`. A frame without a usable `id` cannot be
 * answered, so the host drops it and keeps serving.
 */
import {
	APP_REPORT_LIMITS,
	isReportableMetricId,
	validateAppObservationInput,
} from "./appReports";
import type { AppObservationInputV1, ReportDeclarationV1 } from "./appReports";
import { MAX_ERROR_DETAIL_LENGTH, isProtocolErrorCode } from "./errors";
import type { ProtocolErrorBody, ProtocolErrorCode } from "./errors";
import { isPlainObject, unknownKeys } from "./json";
import type { Validation } from "./json";
import {
	isCatalogName,
	isManifestScope,
	isSensorCapability,
	sensorDeclarationIssues,
} from "./manifest";
import type {
	CollectionDeclarationV1,
	ManifestScope,
	SensorDeclarationV1,
} from "./manifest";
import {
	PROTOCOL_LIMITS,
	isCollectionName,
	isRecordId,
	validateRecord,
	validateRecordPut,
} from "./records";
import type { RecordPutV1, RecordV1 } from "./records";
import { isProtocolVersionList } from "./version";

/** Cross-device sync as the app may see it. No identity, no key material. */
export type SyncState =
	/** This host offers no sync (for example, outside the platform). */
	| "unavailable"
	/** Sync is off for this app. */
	| "off"
	/** Sync is on and unlocked on this device. */
	| "on"
	/** Sync is on, but this device has not unlocked the key yet. */
	| "locked";

export interface SyncStatusV1 {
	state: SyncState;
}

const SYNC_STATES: readonly string[] = ["unavailable", "off", "on", "locked"];

export interface HelloParams {
	versions: number[];
	sdkVersion?: string;
}

export interface HelloResultV1 {
	v: number;
	scopes: ManifestScope[];
	collections: CollectionDeclarationV1[];
	/** The metrics the app may report; empty without the `observations.report` scope. */
	reports?: ReportDeclarationV1[];
	/**
	 * The sensors the app was granted to open: the manifest's `sensors`, as the
	 * host holds them. Absent when the app has none.
	 */
	sensors?: SensorDeclarationV1[];
	sync: SyncStatusV1;
}

export interface ReportResultV1 {
	/** How many values were stored (all of them, or the call failed). */
	accepted: number;
}

export interface ListParams {
	collection: string;
	/** Only records with `updatedAtMs >= since`. */
	since?: number;
	limit?: number;
	/** Opaque; from the previous page. */
	cursor?: string;
}

export interface ListResultV1 {
	records: RecordV1[];
	/** Null on the last page. */
	cursor: string | null;
}

/**
 * A sensor an app can ask the host for (`camera`, `microphone`, later more).
 * The vocabulary is open: the host answers `capability_unsupported` for one
 * it does not offer.
 */
export type DeviceCapability = string;

export const DEVICE_LIMITS = Object.freeze({
	/** Metric ids one `devices.open` may name. The catalog holds a few hundred. */
	maxMetrics: 1024,
	/** Group names or feature kinds one `devices.open` may name. */
	maxNames: 64,
	maxCapabilityLength: 32,
	maxPortIdLength: 128,
});

const DEVICE_CAPABILITY = /^[a-z][a-z0-9_-]{0,31}$/;

export function isDeviceCapability(value: unknown): value is DeviceCapability {
	return typeof value === "string" && DEVICE_CAPABILITY.test(value);
}

/**
 * What the app is doing with the sensor, for the host's capture indicator.
 * Open vocabulary (`spot`, `monitor` today): the host answers
 * `capability_unsupported` with detail `intent` for one it does not know.
 */
export type DeviceIntent = string;

export const DEVICE_HINT_LIMITS = Object.freeze({
	maxHints: 8,
	maxKeyLength: 32,
	maxStringLength: 64,
	/** The longest run an app may ask for: one day. */
	maxDurationS: 86_400,
});

export type DeviceHintValue = string | number | boolean;

export interface DevicesOpenParams {
	capability: DeviceCapability;
	/**
	 * Catalog metric ids the app wants; the person grants them one by one.
	 * Give this, `groups`, or both.
	 */
	metrics?: string[];
	/**
	 * Catalog grant groups the app wants whole (`camera.heart` and so on), so
	 * an app that wants every metric of a group needs no metric list. They are
	 * the groups its manifest `sensors` entry declares.
	 */
	groups?: string[];
	/** Catalog feature kinds the app wants as a live stream; asked separately from readings. */
	features?: string[];
	intent?: DeviceIntent;
	/** How long the app expects to run, in seconds; the host may cap it. */
	durationS?: number;
	/** Small and plain; the host ignores a hint it does not know. */
	hints?: Record<string, DeviceHintValue>;
}

/**
 * The immediate answer to `devices.open`. It never waits for the person:
 * `running` arrives later as a `devices.state` event with `devices.opened`.
 */
export type DevicesOpenState = "prompt" | "acquiring";

export interface DevicesOpenResultV1 {
	state: DevicesOpenState;
}

export interface CatalogListParams {
	limit?: number;
	/** Opaque; from the previous page. */
	cursor?: string;
}

/**
 * One page of the host's metric and feature catalog. The entries are checked
 * by the kit that reads them (for example `contactlesskit`), not here, so the
 * protocol holds no metric ids.
 */
export interface CatalogListResultV1 {
	metrics: unknown[];
	features: unknown[];
	/** Present when more entries remain. */
	nextCursor?: string;
}

export type ClientRequest =
	| { id: string; op: "hello"; params: HelloParams }
	| {
			v: number;
			id: string;
			op: "devices.open";
			params: DevicesOpenParams;
	  }
	| {
			v: number;
			id: string;
			op: "catalog.list";
			params: CatalogListParams;
	  }
	| {
			v: number;
			id: string;
			op: "records.put";
			params: { record: RecordPutV1 };
	  }
	| {
			v: number;
			id: string;
			op: "records.get";
			params: { collection: string; id: string };
	  }
	| { v: number; id: string; op: "records.list"; params: ListParams }
	| {
			v: number;
			id: string;
			op: "records.delete";
			params: { collection: string; id: string };
	  }
	| {
			v: number;
			id: string;
			op: "records.clear";
			params: { collection: string };
	  }
	| { v: number; id: string; op: "sync.status"; params: Record<string, never> }
	| {
			v: number;
			id: string;
			op: "sync.request";
			params: Record<string, never>;
	  }
	| {
			v: number;
			id: string;
			op: "observations.report";
			params: { observations: AppObservationInputV1[] };
	  };

export type ClientOp = ClientRequest["op"];

/** What each op returns on success. */
export interface OpResults {
	hello: HelloResultV1;
	"records.put": RecordV1;
	"records.get": { record: RecordV1 | null };
	"records.list": ListResultV1;
	"records.delete": { deleted: boolean };
	"records.clear": Record<string, never>;
	"sync.status": SyncStatusV1;
	"sync.request": SyncStatusV1;
	"observations.report": ReportResultV1;
	"devices.open": DevicesOpenResultV1;
	"catalog.list": CatalogListResultV1;
}

export type HostResponse =
	| { id: string; ok: true; result: unknown }
	| { id: string; ok: false; error: ProtocolErrorBody };

/**
 * The state words a host uses for a device. The vocabulary is open: a state
 * this client does not know arrives as a plain string.
 */
export type DeviceState =
	| "prompt"
	| "acquiring"
	| "running"
	| "paused"
	| "denied"
	| "unavailable"
	| "stopped";

export interface DevicesStateEventData {
	capability: DeviceCapability;
	state: DeviceState | (string & {});
	/** The error code that goes with `denied` or `unavailable`. */
	code?: string;
	/** For example `prompt_timeout` or `in_use`. */
	detail?: string;
}

export interface DevicesOpenedEventData {
	capability: DeviceCapability;
	/** Confirms that the port delivered with this event is the one meant. */
	portId: string;
	/** The protocol the port speaks, for example `elata.contactless` at 1. */
	kitProtocol: { name: string; version: number };
	/** Wall-clock epoch milliseconds of `tMs = 0` on this port. */
	t0EpochMs?: number;
	/** Minutes east of UTC at `t0EpochMs`. */
	tzOffsetMinutes?: number;
	/**
	 * The grant groups the person granted on this port, so an app that asked
	 * for more knows what it got. Missing means "not stated", never "none".
	 */
	groups?: string[];
}

export interface DevicesRevokedEventData {
	capability: DeviceCapability;
	/**
	 * The grant groups the person just switched off. Missing means "not
	 * stated", never "none". The port closes either way; the app may call
	 * `devices.open` again for the groups still granted.
	 */
	groups?: string[];
}

/**
 * The `detail` tokens a host sends with a device state today, by state. The
 * list documents the vocabulary; it is open, so a reader keeps a token it does
 * not know and treats it like no detail at all.
 */
export const DEVICE_STATE_DETAILS = Object.freeze({
	/** With code `permission_denied`. */
	denied: Object.freeze(["prompt_timeout", "browser_blocked"] as const),
	/** With code `device_unavailable`. */
	unavailable: Object.freeze(["in_use", "capacity"] as const),
	/** Why the port closed. */
	stopped: Object.freeze([
		"user",
		"time_limit",
		"hidden",
		"spot_done",
	] as const),
});

export type HostEvent =
	| { event: "sync.status"; data: SyncStatusV1 }
	| { event: "devices.state"; data: DevicesStateEventData }
	| { event: "devices.opened"; data: DevicesOpenedEventData }
	| { event: "devices.revoked"; data: DevicesRevokedEventData };

export type HostMessage = HostResponse | HostEvent;

export type ParsedRequest =
	| { ok: true; request: ClientRequest }
	| {
			ok: false;
			/** Null when the frame has no usable id and must be dropped. */
			id: string | null;
			code: ProtocolErrorCode;
			message: string;
	  };

const MAX_ID_LENGTH = 128;

type ParamCheck = (params: Record<string, unknown>) => string[];

const keyed =
	(keys: readonly string[], check: ParamCheck): ParamCheck =>
	(params) => [
		...check(params),
		...unknownKeys(params, keys).map((k) => `unknown param: ${k}`),
	];

const rowRef: ParamCheck = (p) => [
	...(isCollectionName(p.collection) ? [] : ["bad collection"]),
	...(isRecordId(p.id) ? [] : ["bad id"]),
];

function pageIssues(p: Record<string, unknown>): string[] {
	const issues: string[] = [];
	if (
		p.limit !== undefined &&
		!(
			typeof p.limit === "number" &&
			Number.isInteger(p.limit) &&
			p.limit >= 1 &&
			p.limit <= PROTOCOL_LIMITS.maxListLimit
		)
	)
		issues.push(
			`limit must be an integer from 1 to ${PROTOCOL_LIMITS.maxListLimit}`,
		);
	if (
		p.cursor !== undefined &&
		!(
			typeof p.cursor === "string" &&
			p.cursor.length > 0 &&
			p.cursor.length <= PROTOCOL_LIMITS.maxCursorLength
		)
	)
		issues.push("bad cursor");
	return issues;
}

const HINT_KEY = /^[a-z][A-Za-z0-9_]*$/;

function hintIssues(hints: unknown): string[] {
	if (!isPlainObject(hints)) return ["hints must be an object"];
	const entries = Object.entries(hints);
	const issues: string[] = [];
	if (entries.length > DEVICE_HINT_LIMITS.maxHints)
		issues.push(`hints hold at most ${DEVICE_HINT_LIMITS.maxHints} entries`);
	for (const [key, value] of entries) {
		if (key.length > DEVICE_HINT_LIMITS.maxKeyLength || !HINT_KEY.test(key))
			issues.push("bad hint name");
		const plain =
			typeof value === "boolean" ||
			(typeof value === "number" && Number.isFinite(value)) ||
			(typeof value === "string" &&
				value.length <= DEVICE_HINT_LIMITS.maxStringLength);
		if (!plain) issues.push(`bad hint value: ${key}`);
	}
	return issues;
}

/** The fields of a sensor declaration this client knows; a newer host's extras are dropped. */
function readSensor(s: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = {
		capability: s.capability,
		groups: s.groups,
		purpose: s.purpose,
	};
	if (s.features !== undefined) out.features = s.features;
	return out;
}

const OPS: Readonly<Record<Exclude<ClientOp, "hello">, ParamCheck>> = {
	"devices.open": keyed(
		[
			"capability",
			"metrics",
			"groups",
			"features",
			"intent",
			"durationS",
			"hints",
		],
		(p) => {
			const issues: string[] = [];
			if (!isDeviceCapability(p.capability)) issues.push("bad capability");
			if (p.metrics === undefined && p.groups === undefined)
				issues.push("name metrics, groups, or both");
			if (p.metrics !== undefined) {
				const list = p.metrics;
				if (!Array.isArray(list) || list.length > DEVICE_LIMITS.maxMetrics)
					issues.push(
						`metrics must list at most ${DEVICE_LIMITS.maxMetrics} metric ids`,
					);
				else {
					if (!list.every(isReportableMetricId)) issues.push("bad metric id");
					if (new Set(list).size !== list.length)
						issues.push("metric ids repeat");
				}
			}
			for (const key of ["groups", "features"] as const) {
				const list = p[key];
				if (list === undefined) continue;
				if (!Array.isArray(list) || list.length > DEVICE_LIMITS.maxNames)
					issues.push(
						`${key} must list at most ${DEVICE_LIMITS.maxNames} names`,
					);
				else {
					if (!list.every(isCatalogName)) issues.push(`bad ${key} name`);
					if (new Set(list).size !== list.length) issues.push(`${key} repeat`);
				}
			}
			if (p.intent !== undefined && !isDeviceCapability(p.intent))
				issues.push("bad intent");
			if (
				p.durationS !== undefined &&
				!(
					typeof p.durationS === "number" &&
					Number.isInteger(p.durationS) &&
					p.durationS >= 1 &&
					p.durationS <= DEVICE_HINT_LIMITS.maxDurationS
				)
			)
				issues.push(
					`durationS must be an integer from 1 to ${DEVICE_HINT_LIMITS.maxDurationS}`,
				);
			if (p.hints !== undefined) issues.push(...hintIssues(p.hints));
			return issues;
		},
	),
	"catalog.list": keyed(["limit", "cursor"], pageIssues),
	"records.put": keyed(["record"], (p) => {
		const r = validateRecordPut(p.record);
		return r.ok ? [] : r.issues;
	}),
	"records.get": keyed(["collection", "id"], rowRef),
	"records.delete": keyed(["collection", "id"], rowRef),
	"records.list": keyed(["collection", "since", "limit", "cursor"], (p) => {
		const issues: string[] = [];
		if (!isCollectionName(p.collection)) issues.push("bad collection");
		if (
			p.since !== undefined &&
			!(
				typeof p.since === "number" &&
				Number.isInteger(p.since) &&
				p.since >= 0
			)
		)
			issues.push("since must be a non-negative integer");
		if (
			p.limit !== undefined &&
			!(
				typeof p.limit === "number" &&
				Number.isInteger(p.limit) &&
				p.limit >= 1 &&
				p.limit <= PROTOCOL_LIMITS.maxListLimit
			)
		)
			issues.push(
				`limit must be an integer from 1 to ${PROTOCOL_LIMITS.maxListLimit}`,
			);
		if (
			p.cursor !== undefined &&
			!(
				typeof p.cursor === "string" &&
				p.cursor.length > 0 &&
				p.cursor.length <= PROTOCOL_LIMITS.maxCursorLength
			)
		)
			issues.push("bad cursor");
		return issues;
	}),
	"records.clear": keyed(["collection"], (p) =>
		isCollectionName(p.collection) ? [] : ["bad collection"],
	),
	"sync.status": keyed([], () => []),
	"sync.request": keyed([], () => []),
	"observations.report": keyed(["observations"], (p) => {
		const list = p.observations;
		if (
			!Array.isArray(list) ||
			list.length === 0 ||
			list.length > APP_REPORT_LIMITS.maxPerCall
		)
			return [
				`observations must list 1 to ${APP_REPORT_LIMITS.maxPerCall} values`,
			];
		const issues = list.flatMap((o, i) => {
			const r = validateAppObservationInput(o);
			return r.ok
				? []
				: r.issues.map((issue) => `observations[${i}]: ${issue}`);
		});
		const ids = list.map((o) => (isPlainObject(o) ? o.id : undefined));
		if (new Set(ids).size !== ids.length) issues.push("observation ids repeat");
		return issues;
	}),
};

const helloCheck = keyed(["versions", "sdkVersion"], (p) => [
	...(isProtocolVersionList(p.versions)
		? []
		: ["versions must list positive integers"]),
	...(p.sdkVersion === undefined ||
	(typeof p.sdkVersion === "string" && p.sdkVersion.length <= 64)
		? []
		: ["bad sdkVersion"]),
]);

/**
 * Parses an incoming request frame on the host side.
 *
 * @param version the version settled by hello, or null/undefined before it.
 */
export function parseClientRequest(
	frame: unknown,
	version?: number | null,
): ParsedRequest {
	if (
		!isPlainObject(frame) ||
		typeof frame.id !== "string" ||
		frame.id.length === 0 ||
		frame.id.length > MAX_ID_LENGTH
	)
		return {
			ok: false,
			id: null,
			code: "invalid_message",
			message: "no usable id",
		};
	const id = frame.id;
	const fail = (code: ProtocolErrorCode, message: string): ParsedRequest => ({
		ok: false,
		id,
		code,
		message,
	});
	if (typeof frame.op !== "string")
		return fail("invalid_message", "op must be a string");
	const params = frame.params === undefined ? {} : frame.params;
	if (!isPlainObject(params))
		return fail("invalid_message", "params must be an object");

	if (frame.op === "hello") {
		const issues = [
			...helloCheck(params),
			...unknownKeys(frame, ["id", "op", "params", "v"]).map(
				(k) => `unknown field: ${k}`,
			),
		];
		if (issues.length) return fail("invalid_message", issues.join("; "));
		const hello: HelloParams = { versions: [...(params.versions as number[])] };
		if (typeof params.sdkVersion === "string")
			hello.sdkVersion = params.sdkVersion;
		return { ok: true, request: { id, op: "hello", params: hello } };
	}

	if (version === null || version === undefined)
		return fail("not_ready", "send hello first");
	if (frame.v !== version)
		return fail(
			"protocol_mismatch",
			`expected v ${version}, got ${String(frame.v)}`,
		);
	const check = (OPS as Record<string, ParamCheck | undefined>)[frame.op];
	if (!check) return fail("unknown_op", `unknown op: ${frame.op}`);
	const issues = [
		...check(params),
		...unknownKeys(frame, ["id", "op", "params", "v"]).map(
			(k) => `unknown field: ${k}`,
		),
	];
	if (issues.length) return fail("invalid_message", issues.join("; "));
	return {
		ok: true,
		request: { v: version, id, op: frame.op, params } as ClientRequest,
	};
}

export function isSyncStatus(value: unknown): value is SyncStatusV1 {
	return (
		isPlainObject(value) &&
		typeof value.state === "string" &&
		SYNC_STATES.includes(value.state) &&
		unknownKeys(value, ["state"]).length === 0
	);
}

const nonEmptyString = (v: unknown, max: number): v is string =>
	typeof v === "string" && v.length > 0 && v.length <= max;

const optionalToken = (v: unknown, max: number): boolean =>
	v === undefined || nonEmptyString(v, max);

function isDevicesState(data: unknown): data is DevicesStateEventData {
	return (
		isPlainObject(data) &&
		isDeviceCapability(data.capability) &&
		nonEmptyString(data.state, 32) &&
		optionalToken(data.code, 64) &&
		optionalToken(data.detail, MAX_ERROR_DETAIL_LENGTH)
	);
}

function isDevicesOpened(data: unknown): data is DevicesOpenedEventData {
	if (!isPlainObject(data)) return false;
	const kit = data.kitProtocol;
	return (
		isDeviceCapability(data.capability) &&
		nonEmptyString(data.portId, DEVICE_LIMITS.maxPortIdLength) &&
		isPlainObject(kit) &&
		nonEmptyString(kit.name, 64) &&
		typeof kit.version === "number" &&
		Number.isInteger(kit.version) &&
		kit.version >= 1 &&
		(data.t0EpochMs === undefined ||
			(typeof data.t0EpochMs === "number" &&
				Number.isInteger(data.t0EpochMs) &&
				data.t0EpochMs >= 0)) &&
		(data.tzOffsetMinutes === undefined ||
			(typeof data.tzOffsetMinutes === "number" &&
				Number.isInteger(data.tzOffsetMinutes)))
	);
}

function isDevicesRevoked(data: unknown): data is DevicesRevokedEventData {
	return isPlainObject(data) && isDeviceCapability(data.capability);
}

function isGroupList(value: unknown): value is string[] {
	return (
		Array.isArray(value) &&
		value.length <= DEVICE_LIMITS.maxNames &&
		value.every((g) => nonEmptyString(g, 128))
	);
}

/**
 * `groups` on `devices.opened` and `devices.revoked` is optional and read
 * tolerantly: a malformed list is dropped, never the event, because the port
 * and the revocation still hold without it.
 */
function withReadableGroups(frame: Record<string, unknown>): HostEvent {
	const data = frame.data as Record<string, unknown>;
	if (
		(frame.event !== "devices.opened" && frame.event !== "devices.revoked") ||
		data.groups === undefined ||
		isGroupList(data.groups)
	) {
		return frame as unknown as HostEvent;
	}
	const { groups: _dropped, ...rest } = data;
	return { ...frame, data: rest } as unknown as HostEvent;
}

/** Parses a frame the app receives from the host. */
export function parseHostMessage(frame: unknown): Validation<HostMessage> {
	if (!isPlainObject(frame)) return { ok: false, issues: ["not an object"] };
	if ("event" in frame) {
		const valid =
			(frame.event === "sync.status" && isSyncStatus(frame.data)) ||
			(frame.event === "devices.state" && isDevicesState(frame.data)) ||
			(frame.event === "devices.opened" && isDevicesOpened(frame.data)) ||
			(frame.event === "devices.revoked" && isDevicesRevoked(frame.data));
		if (valid) return { ok: true, value: withReadableGroups(frame) };
		return { ok: false, issues: ["unknown or malformed event"] };
	}
	if (typeof frame.id !== "string" || frame.id.length === 0)
		return { ok: false, issues: ["missing id"] };
	if (frame.ok === true)
		return { ok: true, value: frame as unknown as HostResponse };
	if (frame.ok === false && isPlainObject(frame.error)) {
		// Read the error tolerantly: a request must fail with something the app
		// can act on, never hang until its timeout because the host's error
		// carries a code or a detail this client does not know.
		const error: {
			code: ProtocolErrorCode;
			message?: string;
			detail?: string;
		} = {
			code: isProtocolErrorCode(frame.error.code)
				? frame.error.code
				: "internal",
		};
		if (typeof frame.error.message === "string")
			error.message = frame.error.message;
		if (nonEmptyString(frame.error.detail, MAX_ERROR_DETAIL_LENGTH))
			error.detail = frame.error.detail;
		return {
			ok: true,
			value: { id: frame.id, ok: false, error } as HostResponse,
		};
	}
	return { ok: false, issues: ["malformed response"] };
}

/** Checks that a successful result has the shape its op promises. */
export function validateOpResult<Op extends ClientOp>(
	op: Op,
	result: unknown,
): Validation<OpResults[Op]> {
	const ok = (): Validation<OpResults[Op]> => ({
		ok: true,
		value: result as OpResults[Op],
	});
	const bad = (issue: string): Validation<OpResults[Op]> => ({
		ok: false,
		issues: [issue],
	});
	switch (op) {
		case "hello": {
			if (!isPlainObject(result)) return bad("not an object");
			const r = result;
			if (typeof r.v !== "number" || !Number.isInteger(r.v) || r.v < 1)
				return bad("bad v");
			if (!Array.isArray(r.scopes)) return bad("bad scopes");
			if (
				!Array.isArray(r.collections) ||
				!r.collections.every(
					(c) =>
						isPlainObject(c) &&
						isCollectionName(c.name) &&
						isRecordDataClass(c.dataClass) &&
						(c.merge === "append" || c.merge === "lww"),
				)
			)
				return bad("bad collections");
			if (
				r.reports !== undefined &&
				!(
					Array.isArray(r.reports) &&
					r.reports.every(
						(d) =>
							isPlainObject(d) &&
							isReportableMetricId(d.metricId) &&
							(d.unit === null || typeof d.unit === "string"),
					)
				)
			)
				return bad("bad reports");
			if (!isSyncStatus(r.sync)) return bad("bad sync");
			if (r.sensors !== undefined && !Array.isArray(r.sensors))
				return bad("bad sensors");
			// A host newer than this client may grant a scope or a sensor it has
			// never heard of. Drop what it cannot read and never fail the hello, or
			// every installed app would break the day the host adds one.
			const out: Record<string, unknown> = {
				...r,
				scopes: r.scopes.filter(isManifestScope),
			};
			if (Array.isArray(r.sensors))
				out.sensors = r.sensors
					.filter(isPlainObject)
					.filter(
						(s) =>
							isSensorCapability(s.capability) &&
							sensorDeclarationIssues([readSensor(s)]).length === 0,
					)
					.map(readSensor);
			return { ok: true, value: out as unknown as OpResults[Op] };
		}
		case "records.put":
			return validateRecord(result).ok ? ok() : bad("not a record");
		case "records.get":
			return isPlainObject(result) &&
				(result.record === null || validateRecord(result.record).ok)
				? ok()
				: bad("bad record");
		case "records.list":
			return isPlainObject(result) &&
				Array.isArray(result.records) &&
				result.records.every((r) => validateRecord(r).ok) &&
				(result.cursor === null || typeof result.cursor === "string")
				? ok()
				: bad("bad page");
		case "records.delete":
			return isPlainObject(result) && typeof result.deleted === "boolean"
				? ok()
				: bad("bad delete result");
		case "records.clear":
			return isPlainObject(result) ? ok() : bad("bad clear result");
		case "sync.status":
		case "sync.request":
			return isSyncStatus(result) ? ok() : bad("bad sync status");
		case "observations.report":
			return isPlainObject(result) &&
				typeof result.accepted === "number" &&
				Number.isInteger(result.accepted) &&
				result.accepted >= 0
				? ok()
				: bad("bad report result");
		case "devices.open":
			return isPlainObject(result) &&
				(result.state === "prompt" || result.state === "acquiring")
				? ok()
				: bad("bad devices.open result");
		case "catalog.list":
			return isPlainObject(result) &&
				Array.isArray(result.metrics) &&
				Array.isArray(result.features) &&
				(result.nextCursor === undefined ||
					nonEmptyString(result.nextCursor, PROTOCOL_LIMITS.maxCursorLength))
				? ok()
				: bad("bad catalog page");
		default:
			return bad("unknown op");
	}
}
