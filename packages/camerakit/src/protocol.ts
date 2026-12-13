/**
 * Wire protocol of the host-owned camera and microphone port (`elata.camera/1`).
 *
 * The host owns the sensors. A sandboxed app receives plain data over a
 * `MessagePort` and never frames, pixels or audio samples: no binary values
 * cross this port. Every message is a plain object with `proto` and `type`.
 *
 * The reader is tolerant. A message of an unknown `type`, an unknown field,
 * or an unknown enum value is ignored or read as "not validated". It is never
 * an error, so the host can add messages and fields without breaking apps.
 *
 * Times: `tMs` is on the host's clock and is 0 when the device session opened.
 * `seq` is a per-session counter that starts at 1. A gap in `seq` means the
 * host coalesced messages; it is not an error.
 */

export const CAMERA_PROTOCOL = "elata.camera/1" as const;

export const MESSAGE_TYPES = [
	"state",
	"guidance",
	"live",
	"beat",
	"metric",
	"features",
	"reading",
] as const;

export type CameraMessageType = (typeof MESSAGE_TYPES)[number];

/** Upper bound on the numbers in one `features` message. Larger payloads are dropped. */
export const MAX_FEATURE_VALUES = 4096;

/**
 * Evidence carried with a value. The host sets it; an app cannot. Values the
 * client does not know are passed through as strings and must be treated as
 * "not validated".
 */
export interface Evidence {
	status: "experimental" | (string & {});
	claimLevel: "no-claim" | (string & {});
}

export interface FaceBox {
	/** All four fields are fractions of the frame, 0..1. */
	x: number;
	y: number;
	w: number;
	h: number;
}

/** The device-state vocabulary is open: unknown codes arrive as plain strings. */
export interface StateMessage {
	proto: typeof CAMERA_PROTOCOL;
	type: "state";
	state: string;
}

export interface GuidanceMessage {
	proto: typeof CAMERA_PROTOCOL;
	type: "guidance";
	seq: number;
	tMs: number;
	framingCode: string;
	motionCode: string;
	faceBox: FaceBox | null;
	/** 0..1, null when not measured. */
	light: { face: number | null; scene: number | null };
	stall: boolean;
}

export interface LiveMessage {
	proto: typeof CAMERA_PROTOCOL;
	type: "live";
	seq: number;
	tMs: number;
	heartRate: number | null;
	/** Null until the estimate is ready. */
	hrvRmssd: number | null;
	respirationRate: number | null;
	/** 0..1 */
	quality: number;
	/** 0..1 */
	confidence: number;
	warmingUp: boolean;
	readingTier: string;
}

export interface BeatMessage {
	proto: typeof CAMERA_PROTOCOL;
	type: "beat";
	seq: number;
	tMs: number;
	/** Inter-beat interval in milliseconds. */
	ibiMs: number;
	/** 0..1 */
	confidence: number;
}

export type MetricValue = number | string | boolean | null;

export interface MetricMessage {
	proto: typeof CAMERA_PROTOCOL;
	type: "metric";
	seq: number;
	tMs: number;
	/** A catalog metric id. The client holds no id list; read the catalog. */
	id: string;
	version?: number;
	value: MetricValue;
	evidence?: Evidence;
}

export interface FeaturesMessage {
	proto: typeof CAMERA_PROTOCOL;
	type: "features";
	seq: number;
	tMs: number;
	/** A catalog feature kind. */
	kind: string;
	kindVersion?: number;
	/** Plain finite numbers only, at most `MAX_FEATURE_VALUES`. */
	values: number[];
	evidence?: Evidence;
}

export interface ReadingMessage {
	proto: typeof CAMERA_PROTOCOL;
	type: "reading";
	seq: number;
	tMs: number;
	/** The committed observation, written by the host. Typed once app-sdk is available. */
	observation: unknown;
	evidence?: Evidence;
}

export type CameraMessage =
	| StateMessage
	| GuidanceMessage
	| LiveMessage
	| BeatMessage
	| MetricMessage
	| FeaturesMessage
	| ReadingMessage;
