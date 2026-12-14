import {
	isFiniteNumber,
	isNonEmptyString,
	isSeq,
	isTime,
	isUnitInterval,
	isVersion,
	isWireObject,
	readMetricMessage,
	readReadingMessage,
	readStateMessage,
	withEvidence,
	type WireObject,
} from "./core/wire";
import {
	CONTACTLESS_PROTOCOL,
	MAX_FEATURE_VALUES,
	MICROPHONE_FEATURE_KINDS,
	PORT_MESSAGE_TYPES,
	type ContactlessMessage,
	type FaceBox,
	type FeaturesMessage,
	type GuidanceMessage,
	type PortCapability,
} from "./protocol";

type Obj = WireObject;
const isObj = isWireObject;
const isUnit = isUnitInterval;

function numberOrNull(v: unknown): number | null | undefined {
	if (v === null) return null;
	return isFiniteNumber(v) ? v : undefined;
}
function unitOrNull(v: unknown): number | null | undefined {
	if (v === null) return null;
	return isUnit(v) ? v : undefined;
}

function readFaceBox(v: unknown): FaceBox | null | undefined {
	if (v === null) return null;
	if (!isObj(v)) return undefined;
	const { x, y, w, h } = v;
	if (!isUnit(x) || !isUnit(y) || !isUnit(w) || !isUnit(h)) return undefined;
	return { x, y, w, h };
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

function readMessage(data: unknown): ContactlessMessage | null {
	if (!isObj(data) || data.proto !== CONTACTLESS_PROTOCOL) return null;
	const proto = CONTACTLESS_PROTOCOL;

	switch (data.type) {
		case "state":
			return readStateMessage(data, proto);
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
		case "metric":
			return readMetricMessage(data, proto);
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
		case "reading":
			return readReadingMessage(data, proto);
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

export { seqGap } from "./core/wire";
