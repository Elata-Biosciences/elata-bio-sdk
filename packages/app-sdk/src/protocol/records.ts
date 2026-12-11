/**
 * The record envelope: the unit an app stores through the host.
 *
 * - `id` is chosen by the app, so a retried write cannot create a duplicate.
 *   A put is an upsert on (collection, id).
 * - `dataClass` states what the data is; the host checks it against the
 *   collection's manifest declaration and decides where the record lives.
 * - Records carry no identity: no wallet, user id or pseudonym ever appears.
 */
import { isRecordDataClass } from "./dataClasses";
import type { RecordDataClass } from "./dataClasses";
import {
	MAX_JSON_DEPTH,
	isJsonValue,
	isPlainObject,
	jsonByteLength,
	unknownKeys,
} from "./json";
import type { JsonValue, Validation } from "./json";

export const RECORD_SCHEMA = "elata.record/v1" as const;

export const PROTOCOL_LIMITS = Object.freeze({
	/** Largest record `data`, as UTF-8 JSON. Matches the largest sync padding bucket. */
	maxRecordBytes: 64 * 1024,
	maxJsonDepth: MAX_JSON_DEPTH,
	defaultListLimit: 100,
	maxListLimit: 500,
	maxCursorLength: 512,
	handshakeTimeoutMs: 5_000,
});

const COLLECTION_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
const RECORD_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export function isCollectionName(value: unknown): value is string {
	return typeof value === "string" && COLLECTION_PATTERN.test(value);
}

export function isRecordId(value: unknown): value is string {
	return typeof value === "string" && RECORD_ID_PATTERN.test(value);
}

/** What an app sends to store a record. */
export interface RecordPutV1 {
	collection: string;
	id: string;
	dataClass: RecordDataClass;
	data: JsonValue;
}

/** A stored record, as the host returns it. */
export interface RecordV1 extends RecordPutV1 {
	schema: typeof RECORD_SCHEMA;
	/** When the host last wrote this record, in epoch milliseconds. */
	updatedAtMs: number;
}

const PUT_KEYS = ["collection", "id", "dataClass", "data"] as const;

function putIssues(value: Record<string, unknown>): string[] {
	const issues: string[] = [];
	if (!isCollectionName(value.collection))
		issues.push("collection must match ^[a-z][a-z0-9_]{0,63}$");
	if (!isRecordId(value.id))
		issues.push("id must match ^[A-Za-z0-9_-]{1,128}$");
	if (!isRecordDataClass(value.dataClass))
		issues.push('dataClass must be 1, 2 or "public" for records');
	if (value.data === undefined || !isJsonValue(value.data))
		issues.push("data must be a plain JSON value");
	return issues;
}

/**
 * Checks a put's shape. Size is checked separately (`isWithinRecordSize`)
 * because it has its own error code.
 */
export function validateRecordPut(value: unknown): Validation<RecordPutV1> {
	if (!isPlainObject(value)) return { ok: false, issues: ["not an object"] };
	const issues = putIssues(value);
	for (const key of unknownKeys(value, PUT_KEYS))
		issues.push(`unknown field: ${key}`);
	return issues.length
		? { ok: false, issues }
		: { ok: true, value: value as unknown as RecordPutV1 };
}

export function isWithinRecordSize(data: JsonValue): boolean {
	return jsonByteLength(data) <= PROTOCOL_LIMITS.maxRecordBytes;
}

export function validateRecord(value: unknown): Validation<RecordV1> {
	if (!isPlainObject(value)) return { ok: false, issues: ["not an object"] };
	const issues = putIssues(value);
	if (value.schema !== RECORD_SCHEMA)
		issues.push(`schema must be ${RECORD_SCHEMA}`);
	if (
		typeof value.updatedAtMs !== "number" ||
		!Number.isInteger(value.updatedAtMs) ||
		value.updatedAtMs < 0
	)
		issues.push("updatedAtMs must be a non-negative integer");
	for (const key of unknownKeys(value, [...PUT_KEYS, "schema", "updatedAtMs"]))
		issues.push(`unknown field: ${key}`);
	return issues.length
		? { ok: false, issues }
		: { ok: true, value: value as unknown as RecordV1 };
}
