import type { MetricObservationV1 } from "@elata-biosciences/app-sdk/protocol";

/**
 * Wire protocol of the host-owned contactless ports (`elata.contactless/1`).
 *
 * The host owns the sensors. A sandboxed app receives plain data over a
 * `MessagePort` and never frames, pixels or audio samples: no binary values
 * cross a port. Every message is a plain object with `proto` and `type`.
 * The camera port and the microphone port speak this one protocol; each
 * carries its own subset of the message types (see `PORT_MESSAGE_TYPES`).
 *
 * The reader is tolerant. A message of an unknown `type`, a type that does
 * not belong on the port, an unknown field, or an unknown enum value is
 * ignored or read as "not validated". It is never an error, so the host can
 * add messages and fields without breaking apps.
 *
 * Times: `tMs` is milliseconds on the host monotonic clock and is 0 when the
 * device session opened (`devices.opened`). `seq` is one counter per port that
 * starts at 1 and is assigned when the host produces the message, so a gap in
 * `seq` means the host coalesced messages; it is not an error. Every message
 * carries both, state and guidance included: a message without either is
 * invalid.
 */

export const CONTACTLESS_PROTOCOL = "elata.contactless/1" as const;

/**
 * The committed observation a `reading` carries. The type comes from
 * `@elata-biosciences/app-sdk/protocol`, and only the type: this package
 * imports no code from it.
 */
export type ContactlessObservation = MetricObservationV1;

/**
 * `type` of the message that hands a port to a frame outside the Elata host
 * (see `receiveStandalonePort`). Inside the Elata host the port arrives with
 * the `devices.opened` event and no such message is sent.
 */
export const STANDALONE_PORT_MESSAGE = "elata.contactless:port" as const;

/**
 * Message types of the camera port. These are all the types in the protocol.
 */
export const CAMERA_MESSAGE_TYPES = [
	"state",
	"guidance",
	"live",
	"beat",
	"metric",
	"features",
	"reading",
] as const;

/**
 * Message types of the microphone port. It carries no `guidance`, `live` or
 * `beat`: the host draws microphone guidance itself.
 */
export const MICROPHONE_MESSAGE_TYPES = [
	"state",
	"metric",
	"features",
	"reading",
] as const;

/** Every message type of the protocol. */
export const MESSAGE_TYPES = CAMERA_MESSAGE_TYPES;

export type ContactlessMessageType = (typeof MESSAGE_TYPES)[number];

/** The sensor a port belongs to. */
export type PortCapability = "camera" | "microphone";

export const PORT_MESSAGE_TYPES = {
	camera: CAMERA_MESSAGE_TYPES,
	microphone: MICROPHONE_MESSAGE_TYPES,
} as const;

export type PortMessageType<C extends PortCapability> =
	(typeof PORT_MESSAGE_TYPES)[C][number];

/**
 * The only `features` kind the microphone port may carry. A privacy guard, not
 * a metric list: any other microphone feature stream is dropped, so no
 * spectrum or sample-like data can arrive on that port even if the host
 * sends it by mistake. The camera port has no such limit.
 */
export const MICROPHONE_FEATURE_KINDS = ["audio.event_topk"] as const;

/** Upper bound on the entries in one `features` message. Larger payloads are dropped. */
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
	proto: typeof CONTACTLESS_PROTOCOL;
	type: "state";
	seq: number;
	tMs: number;
	state: string;
}

export interface GuidanceMessage {
	proto: typeof CONTACTLESS_PROTOCOL;
	type: "guidance";
	/** Coalesced: a gap in `seq` is normal. */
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
	proto: typeof CONTACTLESS_PROTOCOL;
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
	proto: typeof CONTACTLESS_PROTOCOL;
	type: "beat";
	seq: number;
	tMs: number;
	/** Inter-beat interval in milliseconds. */
	ibiMs: number;
	/** 0..1 */
	confidence: number;
}

export type MetricValue = number | string | boolean | null;

/**
 * One metric value for a window. `windowMs` is the length of the window that
 * ends at `tMs`, so the window is `[tMs - windowMs, tMs]`. `value` is null when
 * the window was excluded, and `exclusionReason` then says why. `evidence` is
 * always present on the wire: the host never sends a metric it has no catalog
 * entry for.
 */
export interface MetricMessage {
	proto: typeof CONTACTLESS_PROTOCOL;
	type: "metric";
	seq: number;
	tMs: number;
	/** A catalog metric id. The client holds no id list; read the catalog. */
	metricId: string;
	metricVersion: number;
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

/**
 * One frame of a feature stream. `shape` lists the dimensions and `data` is
 * flattened row-major over them, so `data.length` is the product of `shape`.
 * A `null` entry is a value the producer marks absent (a hand that is not in
 * view). Class labels never travel here; the catalog holds them per
 * `kind@kindVersion`.
 */
export interface FeaturesMessage {
	proto: typeof CONTACTLESS_PROTOCOL;
	type: "features";
	seq: number;
	tMs: number;
	/** A catalog feature kind. */
	kind: string;
	kindVersion: number;
	shape: number[];
	/** Finite numbers or null, at most `MAX_FEATURE_VALUES` entries. */
	data: (number | null)[];
	evidence?: Evidence;
}

export interface ReadingMessage {
	proto: typeof CONTACTLESS_PROTOCOL;
	type: "reading";
	seq: number;
	tMs: number;
	/**
	 * The committed observation, written by the host. The parser checks its
	 * schema, ids and value shape; `validateMetricObservation` from app-sdk is
	 * the full check, and an app that stores the value should run it.
	 */
	observation: ContactlessObservation;
	evidence?: Evidence;
}

export type ContactlessMessage =
	| StateMessage
	| GuidanceMessage
	| LiveMessage
	| BeatMessage
	| MetricMessage
	| FeaturesMessage
	| ReadingMessage;
