// Shared by every Elata device-port kit (ContactlessKit and the devices kit):
// the readers for the messages they have in common and the device session that
// opens a port through app-sdk. Apps import a kit's root entry instead.
export {
	MAX_CHANNEL_LENGTH,
	MAX_METRIC_STRING_LENGTH,
	isFiniteNumber,
	isNonEmptyString,
	isPlainData,
	isSeq,
	isTime,
	isUnitInterval,
	isVersion,
	isWireObject,
	readEvidence,
	readMetricMessage,
	readReadingMessage,
	readStateMessage,
	seqGap,
	withEvidence,
} from "./wire";
export type {
	Evidence,
	MetricValue,
	PortMetricMessage,
	PortObservation,
	PortReadingMessage,
	PortStateMessage,
	WireObject,
} from "./wire";
export { observedAtFor, openPortSession } from "./session";
export type {
	DeviceStateInfo,
	ObservedAt,
	PortInfo,
	PortSession,
	PortSessionSpec,
} from "./session";
