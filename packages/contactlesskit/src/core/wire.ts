import type { MetricObservationV1 } from "@elata-biosciences/app-sdk/protocol";

/**
 * The message shapes every Elata device-port kit shares, and the one reader
 * for each. ContactlessKit (`elata.contactless/1`, camera and microphone) and
 * the devices kit (`elata.devices/1`, headband and body sensor) read `state`,
 * `metric` and `reading` with these functions, so a rule about those messages
 * is written once. Only the `proto` string differs between the kits.
 *
 * The readers are tolerant: they return `null` for a malformed message and
 * drop unknown fields, and they never throw. `seq` and `tMs` are required on
 * every message: `seq` is one counter per port that starts at 1, so a gap
 * means the host coalesced messages; `tMs` is milliseconds on the host's
 * monotonic clock, 0 when the port opened.
 */

/** A message read from a port as a plain object. */
export type WireObject = Record<string, unknown>;

export function isWireObject(v: unknown): v is WireObject {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}
export function isFiniteNumber(v: unknown): v is number {
	return typeof v === "number" && Number.isFinite(v);
}
export function isSeq(v: unknown): v is number {
	return typeof v === "number" && Number.isInteger(v) && v >= 1;
}
export function isTime(v: unknown): v is number {
	return isFiniteNumber(v) && v >= 0;
}
export function isUnitInterval(v: unknown): v is number {
	return isFiniteNumber(v) && v >= 0 && v <= 1;
}
export function isNonEmptyString(v: unknown): v is string {
	return typeof v === "string" && v.length > 0;
}
export function isVersion(v: unknown): v is number {
	return typeof v === "number" && Number.isInteger(v) && v >= 1;
}

/** The longest `channel` name a metric may carry (`af7`, `tp_mean`, ...). */
export const MAX_CHANNEL_LENGTH = 32;

/**
 * The longest string `value` a metric may carry. A string value is a label
 * (`neutral`, `low`), never a payload, so a longer one drops the message.
 */
export const MAX_METRIC_STRING_LENGTH = 256;

const MAX_PLAIN_DEPTH = 8;
const MAX_PLAIN_NODES = 4096;

/**
 * True when `v` is plain JSON data: plain objects and arrays, strings, finite
 * numbers, booleans and null, nested at most 8 deep and with at most 4096
 * values. Binary values (ArrayBuffer, typed arrays, DataView, Blob), class
 * instances, functions, symbols, bigints and cyclic structures are rejected.
 */
export function isPlainData(v: unknown): boolean {
	let nodes = 0;
	const walk = (value: unknown, depth: number): boolean => {
		if (++nodes > MAX_PLAIN_NODES || depth > MAX_PLAIN_DEPTH) return false;
		if (value === null) return true;
		if (typeof value === "string" || typeof value === "boolean") return true;
		if (typeof value === "number") return Number.isFinite(value);
		if (typeof value !== "object") return false;
		if (Array.isArray(value)) {
			return value.every((item) => walk(item, depth + 1));
		}
		const proto = Object.getPrototypeOf(value);
		if (proto !== null && Object.getPrototypeOf(proto) !== null) return false;
		return Object.values(value as WireObject).every((item) =>
			walk(item, depth + 1),
		);
	};
	return walk(v, 0);
}

/**
 * Evidence carried with a value. The host sets it; an app cannot. Values the
 * client does not know are passed through as strings and must be treated as
 * "not validated".
 */
export interface Evidence {
	status: "experimental" | (string & {});
	claimLevel: "no-claim" | (string & {});
}

export function readEvidence(v: unknown): Evidence | undefined {
	if (!isWireObject(v)) return undefined;
	if (!isNonEmptyString(v.status) || !isNonEmptyString(v.claimLevel)) {
		return undefined;
	}
	return { status: v.status, claimLevel: v.claimLevel };
}

/** Copies a valid `evidence` from the raw message onto the read one. */
export function withEvidence<T extends object>(
	msg: T,
	raw: WireObject,
): T & { evidence?: Evidence } {
	const evidence = readEvidence(raw.evidence);
	return evidence ? { ...msg, evidence } : msg;
}

/**
 * The committed observation a `reading` carries. The type comes from
 * `@elata-biosciences/app-sdk/protocol`, and only the type: no code is
 * imported from it.
 */
export type PortObservation = MetricObservationV1;

/** The device-state vocabulary is open: unknown words arrive as plain strings. */
export interface PortStateMessage<P extends string> {
	proto: P;
	type: "state";
	seq: number;
	tMs: number;
	state: string;
}

export type MetricValue = number | string | boolean | null;

/**
 * One metric value for a window. `windowMs` is the length of the window that
 * ends at `tMs`, so the window is `[tMs - windowMs, tMs]`. `value` is null when
 * the window was excluded, and `exclusionReason` then says why. `evidence` is
 * always present on the wire: the host never sends a metric it has no catalog
 * entry for.
 */
export interface PortMetricMessage<P extends string> {
	proto: P;
	type: "metric";
	seq: number;
	tMs: number;
	/** A catalog metric id. The client holds no id list; read the catalog. */
	metricId: string;
	metricVersion: number;
	/**
	 * The sensor channel the value is for, when the metric has several (an EEG
	 * electrode such as `af7`, or `tp_mean` for the mean over two). A channel
	 * is never part of `metricId`.
	 */
	channel?: string;
	windowMs: number;
	value: MetricValue;
	/** Open vocabulary; unknown reasons arrive as plain strings. */
	exclusionReason?: string;
	/** 0..1 */
	quality: number;
	/** 0..1, the share of the window that had usable input. */
	coverage: number;
	/** 0..1, when the producer reports one. */
	confidence?: number;
	evidence: Evidence;
}

export interface PortReadingMessage<P extends string> {
	proto: P;
	type: "reading";
	seq: number;
	tMs: number;
	/**
	 * The committed observation, written by the host. The reader checks its
	 * schema, ids and value shape; `validateMetricObservation` from app-sdk is
	 * the full check, and an app that stores the value should run it.
	 */
	observation: PortObservation;
	evidence?: Evidence;
}

const OBSERVATION_SCHEMA = "elata.metric-observation/v1";

/**
 * A light check that the value is shaped like an observation: the schema, the
 * ids, and a finite number or null value.
 */
function readObservation(v: unknown): PortObservation | undefined {
	if (!isWireObject(v) || v.schema !== OBSERVATION_SCHEMA) return undefined;
	if (!isNonEmptyString(v.observationId) || !isNonEmptyString(v.metricId)) {
		return undefined;
	}
	if (!isNonEmptyString(v.metricVersion)) return undefined;
	if (v.value !== null && !isFiniteNumber(v.value)) return undefined;
	return v as unknown as PortObservation;
}

/** Reads a `state` message, or null. `data.type` is not checked here. */
export function readStateMessage<P extends string>(
	data: WireObject,
	proto: P,
): PortStateMessage<P> | null {
	if (!isSeq(data.seq) || !isTime(data.tMs) || !isNonEmptyString(data.state)) {
		return null;
	}
	return {
		proto,
		type: "state",
		seq: data.seq,
		tMs: data.tMs,
		state: data.state,
	};
}

/** Reads a `metric` message, or null. `data.type` is not checked here. */
export function readMetricMessage<P extends string>(
	data: WireObject,
	proto: P,
): PortMetricMessage<P> | null {
	const v = data.value;
	const valueOk =
		v === null ||
		(typeof v === "string" && v.length <= MAX_METRIC_STRING_LENGTH) ||
		typeof v === "boolean" ||
		isFiniteNumber(v);
	const evidence = readEvidence(data.evidence);
	const channelOk =
		data.channel === undefined ||
		(isNonEmptyString(data.channel) &&
			data.channel.length <= MAX_CHANNEL_LENGTH);
	if (
		!isSeq(data.seq) ||
		!isTime(data.tMs) ||
		!isNonEmptyString(data.metricId) ||
		!isVersion(data.metricVersion) ||
		!channelOk ||
		!isTime(data.windowMs) ||
		!valueOk ||
		!isUnitInterval(data.quality) ||
		!isUnitInterval(data.coverage) ||
		evidence === undefined
	) {
		return null;
	}
	const msg: PortMetricMessage<P> = {
		proto,
		type: "metric",
		seq: data.seq,
		tMs: data.tMs,
		metricId: data.metricId,
		metricVersion: data.metricVersion,
		windowMs: data.windowMs,
		value: v as MetricValue,
		quality: data.quality,
		coverage: data.coverage,
		evidence,
	};
	if (data.channel !== undefined) msg.channel = data.channel as string;
	if (isNonEmptyString(data.exclusionReason)) {
		msg.exclusionReason = data.exclusionReason;
	}
	if (isUnitInterval(data.confidence)) msg.confidence = data.confidence;
	return msg;
}

/** Reads a `reading` message, or null. `data.type` is not checked here. */
export function readReadingMessage<P extends string>(
	data: WireObject,
	proto: P,
): PortReadingMessage<P> | null {
	const observation = readObservation(data.observation);
	if (
		!isSeq(data.seq) ||
		!isTime(data.tMs) ||
		!isPlainData(data.observation) ||
		!observation
	) {
		return null;
	}
	const msg: PortReadingMessage<P> = {
		proto,
		type: "reading",
		seq: data.seq,
		tMs: data.tMs,
		observation,
	};
	return withEvidence(msg, data);
}

/**
 * Number of messages the host skipped between two `seq` values of one stream
 * (coalescing), or 0 when they are consecutive or out of order.
 */
export function seqGap(previous: number, next: number): number {
	return next > previous + 1 ? next - previous - 1 : 0;
}
