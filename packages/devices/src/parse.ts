import {
	isWireObject,
	readMetricMessage,
	readReadingMessage,
	readStateMessage,
} from "@elata-biosciences/contactlesskit/core";
import { DEVICES_PROTOCOL, type DevicesMessage } from "./protocol";

/**
 * Read one message from a device port. Returns `null` for anything that is
 * not a well-formed `state`, `metric` or `reading` of `elata.devices/1`:
 * another protocol, any other `type`, or a missing or invalid required field
 * (`seq` and `tMs` are required on every message). Never throws. Unknown extra
 * fields are dropped.
 */
export function parseDevicesMessage(data: unknown): DevicesMessage | null {
	if (!isWireObject(data) || data.proto !== DEVICES_PROTOCOL) return null;
	switch (data.type) {
		case "state":
			return readStateMessage(data, DEVICES_PROTOCOL);
		case "metric":
			return readMetricMessage(data, DEVICES_PROTOCOL);
		case "reading":
			return readReadingMessage(data, DEVICES_PROTOCOL);
		default:
			return null;
	}
}
