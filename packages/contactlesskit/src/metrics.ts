/**
 * Typed metric ids, groups and readings, generated from the host's catalog.
 *
 * The tables in `generated-metrics.ts` hold every metric the host may serve
 * to an app, and nothing else: metrics the host keeps to itself or never
 * serves are not in them, so their ids and groups are not part of these
 * types and cannot be asked for through them. Which of these the host serves
 * to a given app is still the host's call: read it at run time with
 * `discoverReadings`, which only lists what the app was granted.
 */
import type { Evidence, MetricValue } from "./core/wire";
import {
	CONTACTLESS_FEATURE_TABLE,
	CONTACTLESS_GROUP_TABLE,
	CONTACTLESS_METRIC_TABLE,
	METRIC_TABLE_DIGEST,
} from "./generated-metrics";
import type { MetricMessage, PortCapability } from "./protocol";

export { METRIC_TABLE_DIGEST };

type MetricTable = typeof CONTACTLESS_METRIC_TABLE;
type GroupTable = typeof CONTACTLESS_GROUP_TABLE;
type FeatureTable = typeof CONTACTLESS_FEATURE_TABLE;

/** Every metric id an app may ask the host for. */
export type ContactlessMetricId = keyof MetricTable;

/** Every grant group an app may ask the host for. */
export type ContactlessGroup = keyof GroupTable;

/** Every live feature stream an app may ask the host for. */
export type ContactlessFeatureKind = keyof FeatureTable;

/** The grant groups a sensor's port carries. */
export type GroupsOf<C extends PortCapability> = {
	[G in ContactlessGroup]: GroupTable[G]["capability"] extends C ? G : never;
}[ContactlessGroup];

/** The metric ids in one or more grant groups. */
export type MetricIdsOf<G extends ContactlessGroup> = {
	[K in ContactlessMetricId]: MetricTable[K]["group"] extends G ? K : never;
}[ContactlessMetricId];

/** The metric ids a sensor's port carries. */
export type MetricIdsFor<C extends PortCapability> = MetricIdsOf<GroupsOf<C>>;

/** The feature kinds a sensor's port carries. */
export type FeatureKindsFor<C extends PortCapability> = {
	[K in ContactlessFeatureKind]: FeatureTable[K]["capability"] extends C
		? K
		: never;
}[ContactlessFeatureKind];

/** The grant group a metric id belongs to. */
export type GroupOf<Id extends ContactlessMetricId> = MetricTable[Id]["group"];

/** What the kit knows about one metric, from the host's catalog. */
export interface MetricInfo<
	Id extends ContactlessMetricId = ContactlessMetricId,
> {
	id: Id;
	version: number;
	capability: PortCapability;
	group: GroupOf<Id>;
	/** Null means dimensionless. `code` means an integer code; see `labels`. */
	unit: string | null;
	/**
	 * The range the lab defines for the value, `[min, max]`, when it defines
	 * one. A value outside it is still delivered as sent, never clamped.
	 */
	range?: readonly [number, number];
	/** For a `code` metric: `labels[i]` names code `i + 1`. */
	labels?: readonly string[];
	/**
	 * True when production serves the metric to apps today. A metric that is
	 * false here is defined, but the host only serves it once it is cleared;
	 * the mock host serves it either way.
	 */
	servedByDefault: boolean;
}

type RawMetric = {
	readonly version: number;
	readonly capability: string;
	readonly group: string;
	readonly unit: string | null;
	readonly range?: readonly [number, number];
	readonly labels?: readonly string[];
	readonly servedByDefault: boolean;
};

const METRICS = CONTACTLESS_METRIC_TABLE as unknown as Readonly<
	Record<string, RawMetric>
>;
const GROUPS = CONTACTLESS_GROUP_TABLE as unknown as Readonly<
	Record<string, { readonly capability: string }>
>;
const FEATURES = CONTACTLESS_FEATURE_TABLE as unknown as Readonly<
	Record<string, { readonly capability: string; readonly group: string }>
>;
const own = (table: object, key: string) =>
	Object.prototype.hasOwnProperty.call(table, key);

/** Whether a string is a metric id an app may ask for. */
export function isContactlessMetricId(id: string): id is ContactlessMetricId {
	return own(METRICS, id);
}

/** Whether a string is a grant group an app may ask for. */
export function isContactlessGroup(group: string): group is ContactlessGroup {
	return own(GROUPS, group);
}

/** Whether a string is a feature kind an app may ask for. */
export function isContactlessFeatureKind(
	kind: string,
): kind is ContactlessFeatureKind {
	return own(FEATURES, kind);
}

/** The kit's entry for a metric id. */
export function metricInfo<Id extends ContactlessMetricId>(
	id: Id,
): MetricInfo<Id>;
export function metricInfo(id: string): MetricInfo | undefined;
export function metricInfo(id: string): MetricInfo | undefined {
	if (!own(METRICS, id)) return undefined;
	const raw = METRICS[id];
	const info: MetricInfo = {
		id: id as ContactlessMetricId,
		version: raw.version,
		capability: raw.capability as PortCapability,
		group: raw.group as ContactlessGroup as never,
		unit: raw.unit,
		servedByDefault: raw.servedByDefault,
	};
	if (raw.range) info.range = [raw.range[0], raw.range[1]];
	if (raw.labels) info.labels = raw.labels;
	return info;
}

/** Every grant group, in name order. Pass a sensor to keep only its groups. */
export function contactlessGroups<C extends PortCapability>(
	capability?: C,
): GroupsOf<C>[] {
	return Object.keys(GROUPS)
		.filter(
			(g) => capability === undefined || GROUPS[g].capability === capability,
		)
		.sort() as GroupsOf<C>[];
}

/** The sensor whose port carries a grant group. */
export function capabilityOf(group: ContactlessGroup): PortCapability {
	return GROUPS[group].capability as PortCapability;
}

/** Every metric id in a grant group, in id order. */
export function metricIdsOf<G extends ContactlessGroup>(
	group: G,
): MetricIdsOf<G>[] {
	return Object.keys(METRICS)
		.filter((id) => METRICS[id].group === group)
		.sort() as MetricIdsOf<G>[];
}

/**
 * One metric value, typed by its id and joined with the kit's catalog entry,
 * as `onMetric` and `onGroup` deliver it. Built on the client from a
 * `metric` message; nothing here changes what the host sends.
 */
export interface MetricReading<
	Id extends ContactlessMetricId = ContactlessMetricId,
> {
	metricId: Id;
	metricVersion: number;
	group: GroupOf<Id>;
	/** Null means dimensionless. */
	unit: string | null;
	/** Null when the window was excluded; `exclusionReason` says why. */
	value: MetricValue;
	/** For a `code` metric with a number value: the code's name, when the catalog has it. */
	label?: string;
	/** The lab's range for the value, when it defines one. Never applied to `value`. */
	range?: readonly [number, number];
	/** 0..1, how good the input was. */
	quality: number;
	/** 0..1, the share of the window that had usable input. */
	coverage: number;
	/** 0..1, when the producer reports one. */
	confidence?: number;
	/** The window is `[tMs - windowMs, tMs]` on the port's clock. */
	windowMs: number;
	tMs: number;
	seq: number;
	/** The sensor channel, when the metric has several. */
	channel?: string;
	/** Open vocabulary; unknown reasons arrive as plain strings. */
	exclusionReason?: string;
	evidence: Evidence;
}

/**
 * Joins a `metric` message with the kit's entry for its id. Null when the id
 * is not one the kit knows (the host serves a metric newer than this kit):
 * that message still reaches `session.on("metric", ...)`.
 */
export function toMetricReading(message: MetricMessage): MetricReading | null {
	const info = metricInfo(message.metricId);
	if (!info) return null;
	const reading: MetricReading = {
		metricId: info.id,
		metricVersion: message.metricVersion,
		group: info.group,
		unit: info.unit,
		value: message.value,
		quality: message.quality,
		coverage: message.coverage,
		windowMs: message.windowMs,
		tMs: message.tMs,
		seq: message.seq,
		evidence: message.evidence,
	};
	if (info.range) reading.range = info.range;
	if (message.confidence !== undefined) reading.confidence = message.confidence;
	if (message.channel !== undefined) reading.channel = message.channel;
	if (message.exclusionReason !== undefined)
		reading.exclusionReason = message.exclusionReason;
	if (
		info.labels &&
		typeof message.value === "number" &&
		Number.isInteger(message.value)
	) {
		const name = info.labels[message.value - 1];
		if (name !== undefined) reading.label = name;
	}
	return reading;
}
