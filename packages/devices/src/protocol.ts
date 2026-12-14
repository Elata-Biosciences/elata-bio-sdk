import type {
	Evidence,
	MetricValue,
	PortMetricMessage,
	PortObservation,
	PortReadingMessage,
	PortStateMessage,
} from "@elata-biosciences/contactlesskit/core";

/**
 * Wire protocol of the host-owned device ports (`elata.devices/1`): the
 * headband and body-sensor ports.
 *
 * The host owns the device. It pairs it from Elata's own page, decodes its
 * signal there, and sends the app derived values only: band powers, alpha
 * peak, signal quality, battery and the like, as `metric` messages under the
 * catalog's ids, with the electrode or sensor in `channel`. Raw samples never
 * cross the port, and no binary value does. The app never touches Bluetooth.
 *
 * The port carries three message types: `state`, `metric` and `reading`. Their
 * shapes are the ones ContactlessKit uses for the same types, read by the same
 * shared readers; only `proto` differs. Any other type is ignored, so a type
 * the host adds later breaks nothing, and a stream type such as a waveform can
 * never reach a handler.
 *
 * Times: `tMs` is milliseconds on the host monotonic clock and is 0 when the
 * port opened (`devices.opened`). `seq` is one counter per port that starts at
 * 1, so a gap means the host coalesced messages. Every message carries both.
 */
export const DEVICES_PROTOCOL = "elata.devices/1" as const;

/** The message types a device port carries. */
export const DEVICES_MESSAGE_TYPES = ["state", "metric", "reading"] as const;

export type DevicesMessageType = (typeof DEVICES_MESSAGE_TYPES)[number];

/**
 * The devices a port can belong to. The host answers `capability_unsupported`
 * for one it does not offer here (for example a browser without Web
 * Bluetooth).
 */
export const DEVICES_CAPABILITIES = ["headband", "body-sensor"] as const;

export type DevicesCapability = (typeof DEVICES_CAPABILITIES)[number];

export type { Evidence, MetricValue };

/** The committed observation a `reading` carries (`MetricObservationV1`). */
export type DevicesObservation = PortObservation;

/** A state change on the port. The vocabulary is open. */
export type DevicesStateMessage = PortStateMessage<typeof DEVICES_PROTOCOL>;

/**
 * One derived value for a window, such as `eeg.alpha_relative_power` with
 * `channel: "af7"`. `value` is null when the window was excluded.
 */
export type DevicesMetricMessage = PortMetricMessage<typeof DEVICES_PROTOCOL>;

/** A committed observation, written by the host. */
export type DevicesReadingMessage = PortReadingMessage<typeof DEVICES_PROTOCOL>;

export type DevicesMessage =
	| DevicesStateMessage
	| DevicesMetricMessage
	| DevicesReadingMessage;
