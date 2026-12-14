// Host side of the contactless ports: what a page that owns the sensors uses to
// send derived data to an app. Apps import the package root instead.
export { createPortSender } from "./sender";
export type { MessageBody, PortSender, PortSink } from "./sender";
export {
	MAX_BEATS_PER_WINDOW,
	MAX_IBI_MS,
	MIN_IBI_MS,
	engineWindowFromMetrics,
	messagesFromEngineWindow,
} from "./engine";
export type { EngineMetricsLike, EngineWindowOutput } from "./engine";
export { handPortToFrame } from "./handoff";
export type { FrameWindowLike } from "./handoff";
