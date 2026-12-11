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
import { isProtocolErrorCode } from "./errors";
import type { ProtocolErrorBody, ProtocolErrorCode } from "./errors";
import { isPlainObject, unknownKeys } from "./json";
import type { Validation } from "./json";
import { isManifestScope } from "./manifest";
import type { CollectionDeclarationV1, ManifestScope } from "./manifest";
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

export type ClientRequest =
	| { id: string; op: "hello"; params: HelloParams }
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
}

export type HostResponse =
	| { id: string; ok: true; result: unknown }
	| { id: string; ok: false; error: ProtocolErrorBody };

export type HostEvent = { event: "sync.status"; data: SyncStatusV1 };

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

const OPS: Readonly<Record<Exclude<ClientOp, "hello">, ParamCheck>> = {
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

/** Parses a frame the app receives from the host. */
export function parseHostMessage(frame: unknown): Validation<HostMessage> {
	if (!isPlainObject(frame)) return { ok: false, issues: ["not an object"] };
	if ("event" in frame) {
		if (frame.event === "sync.status" && isSyncStatus(frame.data))
			return { ok: true, value: frame as unknown as HostEvent };
		return { ok: false, issues: ["unknown or malformed event"] };
	}
	if (typeof frame.id !== "string" || frame.id.length === 0)
		return { ok: false, issues: ["missing id"] };
	if (frame.ok === true)
		return { ok: true, value: frame as unknown as HostResponse };
	if (
		frame.ok === false &&
		isPlainObject(frame.error) &&
		isProtocolErrorCode(frame.error.code) &&
		(frame.error.message === undefined ||
			typeof frame.error.message === "string")
	)
		return { ok: true, value: frame as unknown as HostResponse };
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
			if (!Array.isArray(r.scopes) || !r.scopes.every(isManifestScope))
				return bad("bad scopes");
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
			return isSyncStatus(r.sync) ? ok() : bad("bad sync");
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
		default:
			return bad("unknown op");
	}
}
