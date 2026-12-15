import {
	groupCatalog,
	type CatalogCapability,
	type CatalogFeature,
	type CatalogGroup,
	type CatalogMetric,
} from "./catalog";
import { loadCatalog, type LoadCatalogOptions } from "./device";
import {
	type GroupsOf,
	type MetricIdsFor,
	capabilityOf,
	isContactlessGroup,
	metricInfo,
} from "./metrics";
import type { PortCapability } from "./protocol";

/** The readings the host lets this app ask for, ready to look up. */
export interface Readings {
	/** Every metric the host serves this app. */
	readonly metrics: readonly CatalogMetric[];
	/** Every live feature stream the host serves this app. */
	readonly features: readonly CatalogFeature[];
	/** The entries sorted into their grant groups. */
	readonly groups: readonly CatalogGroup[];
	/** Whether the host serves this metric id to this app. */
	has(metricId: string): boolean;
	/** The catalog entry for a metric id, or undefined when it is not served. */
	metric(metricId: string): CatalogMetric | undefined;
	/** The sensors the served entries need, in order of first appearance. */
	capabilities(): CatalogCapability[];
	/** The metric ids a sensor's port carries, from the catalog and nothing else. */
	metricIds(capability: CatalogCapability): string[];
	/** The grant group names a sensor's port carries. */
	groupNames(capability: CatalogCapability): string[];
	/**
	 * The served groups of a sensor that this package's types know, typed for
	 * `openContactless`. A group newer than this package is in `groupNames`
	 * and `groups`, not here.
	 */
	grantableGroups<C extends PortCapability>(capability: C): GroupsOf<C>[];
	/** The served metric ids of a sensor that this package's types know. */
	grantableMetrics<C extends PortCapability>(capability: C): MetricIdsFor<C>[];
}

export type DiscoverReadingsOptions = LoadCatalogOptions;

/**
 * Ask the host which readings this app may use. The host already leaves out
 * every group the app's manifest did not ask for, so what comes back is what
 * `openContactless` accepts; nothing here names a metric. Reads every page
 * (see `loadCatalog` for the paging guards).
 *
 * ```ts
 * const readings = await discoverReadings(app.catalog);
 * if (readings.has("heart_rate")) { ... }
 * await openContactless(app.devices, {
 *   capability: "camera",
 *   groups: readings.grantableGroups("camera"),
 * });
 * ```
 */
export async function discoverReadings(
	source: Parameters<typeof loadCatalog>[0],
	options: DiscoverReadingsOptions = {},
): Promise<Readings> {
	const { metrics, features } = await loadCatalog(source, options);
	const byId = new Map(metrics.map((m) => [m.id, m]));
	const groups = groupCatalog({ metrics, features });
	const unique = (values: string[]) => [...new Set(values)];
	return {
		metrics,
		features,
		groups,
		has: (id) => byId.has(id),
		metric: (id) => byId.get(id),
		capabilities: () =>
			unique([
				...metrics.map((m) => m.capability),
				...features.map((f) => f.capability),
			]),
		metricIds: (capability) =>
			unique(
				metrics.filter((m) => m.capability === capability).map((m) => m.id),
			),
		groupNames: (capability) =>
			unique([
				...metrics
					.filter((m) => m.capability === capability)
					.map((m) => m.group),
				...features
					.filter((f) => f.capability === capability)
					.map((f) => f.group),
			]),
		grantableGroups: <C extends PortCapability>(capability: C) =>
			unique([
				...metrics
					.filter((m) => m.capability === capability)
					.map((m) => m.group),
				...features
					.filter((f) => f.capability === capability)
					.map((f) => f.group),
			]).filter(
				(g) => isContactlessGroup(g) && capabilityOf(g) === capability,
			) as GroupsOf<C>[],
		grantableMetrics: <C extends PortCapability>(capability: C) =>
			unique(
				metrics
					.filter((m) => m.capability === capability)
					.map((m) => m.id)
					.filter((id) => metricInfo(id)?.capability === capability),
			) as MetricIdsFor<C>[],
	};
}
