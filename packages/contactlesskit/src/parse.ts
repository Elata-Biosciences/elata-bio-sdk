import {
	CONTACTLESS_PROTOCOL,
	MAX_FEATURE_VALUES,
	MICROPHONE_FEATURE_KINDS,
	PORT_MESSAGE_TYPES,
	type ContactlessMessage,
	type ContactlessObservation,
	type Evidence,
	type FaceBox,
	type FeaturesMessage,
	type GuidanceMessage,
	type MetricMessage,
	type MetricValue,
	type PortCapability,
	type ReadingMessage,
} from "./protocol";

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isFiniteNumber(v: unknown): v is number {
	return typeof v === "number" && Number.isFinite(v);
}
function isSeq(v: unknown): v is number {
	return typeof v === "number" && Number.isInteger(v) && v >= 1;
}
function isTime(v: unknown): v is number {
	return isFiniteNumber(v) && v >= 0;
}
function isUnit(v: unknown): v is number {
	return isFiniteNumber(v) && v >= 0 && v <= 1;
}
function isNonEmptyString(v: unknown): v is string {
	return typeof v === "string" && v.length > 0;
}
function numberOrNull(v: unknown): number | null | undefined {
	if (v === null) return null;
	return isFiniteNumber(v) ? v : undefined;
}
function unitOrNull(v: unknown): number | null | undefined {
	if (v === null) return null;
	return isUnit(v) ? v : undefined;
}

const MAX_PLAIN_DEPTH = 8;
const MAX_PLAIN_NODES = 4096;

/**
 * True when `v` is plain JSON data: plain objects and arrays, strings, finite
 * numbers, booleans and null, nested at most `MAX_PLAIN_DEPTH` deep and with at
 * most `MAX_PLAIN_NODES` values. Binary values (ArrayBuffer, typed arrays,
 * DataView, Blob), class instances, functions, symbols, bigints and cyclic
 * structures are rejected.
 */
function isPlainData(v: unknown): boolean {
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
		return Object.values(value as Obj).every((item) => walk(item, depth + 1));
	};
	return walk(v, 0);
}

const OBSERVATION_SCHEMA = "elata.metric-observation/v1";

/**
 * A light check that the value is shaped like an observation: the schema, the
 * ids, and a finite number or null value. The host writes it; the full check
 * (`validateMetricObservation` in app-sdk) is the app's to run before it stores
 * the value.
 */
function readObservation(v: unknown): ContactlessObservation | undefined {
	if (!isObj(v) || v.schema !== OBSERVATION_SCHEMA) return undefined;
	if (!isNonEmptyString(v.observationId) || !isNonEmptyString(v.metricId)) {
		return undefined;
	}
	if (!isNonEmptyString(v.metricVersion)) return undefined;
	if (v.value !== null && !isFiniteNumber(v.value)) return undefined;
	return v as unknown as ContactlessObservation;
}

function readEvidence(v: unknown): Evidence | undefined {
	if (!isObj(v)) return undefined;
	if (!isNonEmptyString(v.status) || !isNonEmptyString(v.claimLevel)) {
		return undefined;
	}
	return { status: v.status, claimLevel: v.claimLevel };
}

function readFaceBox(v: unknown): FaceBox | null | undefined {
	if (v === null) return null;
	if (!isObj(v)) return undefined;
	const { x, y, w, h } = v;
	if (!isUnit(x) || !isUnit(y) || !isUnit(w) || !isUnit(h)) return undefined;
	return { x, y, w, h };
}

function isVersion(v: unknown): v is number {
	return typeof v === "number" && Number.isInteger(v) && v >= 1;
}
function isShape(v: unknown): v is number[] {
	return (
		Array.isArray(v) &&
		v.length > 0 &&
		v.every((n) => typeof n === "number" && Number.isInteger(n) && n > 0)
	);
}
function shapeSize(shape: number[]): number {
	return shape.reduce((product, n) => product * n, 1);
}

function withEvidence<T extends object>(
	msg: T,
	raw: Obj,
): T & { evidence?: Evidence } {
	const evidence = readEvidence(raw.evidence);
	return evidence ? { ...msg, evidence } : msg;
}

function readMessage(data: unknown): ContactlessMessage | null {
	if (!isObj(data) || data.proto !== CONTACTLESS_PROTOCOL) return null;
	const proto = CONTACTLESS_PROTOCOL;

	switch (data.type) {
		case "state": {
			if (
				!isSeq(data.seq) ||
				!isTime(data.tMs) ||
				!isNonEmptyString(data.state)
			) {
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
		case "guidance": {
			const faceBox = readFaceBox(data.faceBox);
			const light = isObj(data.light) ? data.light : null;
			const face = light ? unitOrNull(light.face) : undefined;
			const scene = light ? unitOrNull(light.scene) : undefined;
			if (
				!isSeq(data.seq) ||
				!isTime(data.tMs) ||
				!isNonEmptyString(data.framingCode) ||
				!isNonEmptyString(data.motionCode) ||
				faceBox === undefined ||
				face === undefined ||
				scene === undefined ||
				typeof data.stall !== "boolean"
			) {
				return null;
			}
			const guidance: GuidanceMessage = {
				proto,
				type: "guidance",
				seq: data.seq,
				tMs: data.tMs,
				framingCode: data.framingCode,
				motionCode: data.motionCode,
				faceBox,
				light: { face, scene },
				stall: data.stall,
			};
			return guidance;
		}
		case "live": {
			const heartRate = numberOrNull(data.heartRate);
			const hrvRmssd = numberOrNull(data.hrvRmssd);
			const respirationRate = numberOrNull(data.respirationRate);
			if (
				!isSeq(data.seq) ||
				!isTime(data.tMs) ||
				heartRate === undefined ||
				hrvRmssd === undefined ||
				respirationRate === undefined ||
				!isUnit(data.quality) ||
				!isUnit(data.confidence) ||
				typeof data.warmingUp !== "boolean" ||
				!isNonEmptyString(data.readingTier)
			) {
				return null;
			}
			return {
				proto,
				type: "live",
				seq: data.seq,
				tMs: data.tMs,
				heartRate,
				hrvRmssd,
				respirationRate,
				quality: data.quality,
				confidence: data.confidence,
				warmingUp: data.warmingUp,
				readingTier: data.readingTier,
			};
		}
		case "beat": {
			if (
				!isSeq(data.seq) ||
				!isTime(data.tMs) ||
				!isFiniteNumber(data.ibiMs) ||
				data.ibiMs <= 0 ||
				!isUnit(data.confidence)
			) {
				return null;
			}
			return {
				proto,
				type: "beat",
				seq: data.seq,
				tMs: data.tMs,
				ibiMs: data.ibiMs,
				confidence: data.confidence,
			};
		}
		case "metric": {
			const v = data.value;
			const valueOk =
				v === null ||
				typeof v === "string" ||
				typeof v === "boolean" ||
				isFiniteNumber(v);
			const evidence = readEvidence(data.evidence);
			if (
				!isSeq(data.seq) ||
				!isTime(data.tMs) ||
				!isNonEmptyString(data.metricId) ||
				!isVersion(data.metricVersion) ||
				!isTime(data.windowMs) ||
				!valueOk ||
				!isUnit(data.quality) ||
				!isUnit(data.coverage) ||
				evidence === undefined
			) {
				return null;
			}
			const msg: MetricMessage = {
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
			if (isNonEmptyString(data.exclusionReason)) {
				msg.exclusionReason = data.exclusionReason;
			}
			if (isUnit(data.confidence)) msg.confidence = data.confidence;
			return msg;
		}
		case "features": {
			const { shape, data: values } = data;
			if (
				!isSeq(data.seq) ||
				!isTime(data.tMs) ||
				!isNonEmptyString(data.kind) ||
				!isVersion(data.kindVersion) ||
				!isShape(shape) ||
				!Array.isArray(values) ||
				values.length > MAX_FEATURE_VALUES ||
				values.length !== shapeSize(shape) ||
				!values.every((n) => n === null || isFiniteNumber(n))
			) {
				return null;
			}
			const msg: FeaturesMessage = {
				proto,
				type: "features",
				seq: data.seq,
				tMs: data.tMs,
				kind: data.kind,
				kindVersion: data.kindVersion,
				shape: shape.slice(),
				data: values.slice(),
			};
			return withEvidence(msg, data);
		}
		case "reading": {
			const observation = readObservation(data.observation);
			if (
				!isSeq(data.seq) ||
				!isTime(data.tMs) ||
				!isPlainData(data.observation) ||
				!observation
			) {
				return null;
			}
			const msg: ReadingMessage = {
				proto,
				type: "reading",
				seq: data.seq,
				tMs: data.tMs,
				observation,
			};
			return withEvidence(msg, data);
		}
		default:
			return null;
	}
}

/**
 * Read one message from a port. Returns `null` for anything that is not a
 * well-formed message of this protocol: another protocol, an unknown `type`,
 * or a known type with a missing or invalid required field (`seq` and `tMs`
 * are required on every type). Never throws. Unknown extra fields are dropped.
 *
 * Pass `capability` to read a specific port. A type that does not belong on
 * that port is ignored (`null`), and the microphone port also drops any
 * `features` kind outside `MICROPHONE_FEATURE_KINDS`. Without `capability`
 * every known type is read.
 */
export function parseContactlessMessage(
	data: unknown,
	capability?: PortCapability,
): ContactlessMessage | null {
	const message = readMessage(data);
	if (!message || capability === undefined) return message;
	const allowed: readonly string[] = PORT_MESSAGE_TYPES[capability] ?? [];
	if (!allowed.includes(message.type)) return null;
	if (
		capability === "microphone" &&
		message.type === "features" &&
		!(MICROPHONE_FEATURE_KINDS as readonly string[]).includes(message.kind)
	) {
		return null;
	}
	return message;
}

/**
 * Number of messages the host skipped between two `seq` values of one stream
 * (coalescing), or 0 when they are consecutive or out of order.
 */
export function seqGap(previous: number, next: number): number {
	return next > previous + 1 ? next - previous - 1 : 0;
}
