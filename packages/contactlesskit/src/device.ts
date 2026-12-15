import type {
	CatalogChannel,
	DeviceChannel,
	DevicesOpenParams,
} from "@elata-biosciences/app-sdk";
import {
	MAX_CATALOG_LIMIT,
	clampCatalogLimit,
	parseCatalogPage,
	type CatalogCapability,
	type CatalogFeature,
	type CatalogMetric,
} from "./catalog";
import {
	openPortSession,
	type DeviceStateInfo,
	type ObservedAt,
	type PortInfo,
} from "./core/session";
import { ContactlessError } from "./errors";
import {
	type ContactlessGroup,
	type ContactlessMetricId,
	type FeatureKindsFor,
	type GroupsOf,
	type MetricIdsFor,
	type MetricIdsOf,
	type MetricReading,
	metricInfo,
	toMetricReading,
} from "./metrics";
import { parseContactlessMessage } from "./parse";
import {
	CONTACTLESS_PROTOCOL,
	type ContactlessMessage,
	type PortCapability,
	type PortMessageType,
} from "./protocol";

/** The kit protocol a port must announce for this client to use it. */
const KIT_NAME = CONTACTLESS_PROTOCOL.split("/")[0];
const KIT_VERSION = Number(CONTACTLESS_PROTOCOL.split("/")[1]);

export { observedAtFor } from "./core/session";
export type { DeviceStateInfo, ObservedAt, PortInfo } from "./core/session";

export interface OpenContactlessOptions<C extends PortCapability> {
	capability: C;
	/**
	 * Metric ids the app wants; the person grants them one by one. Give this,
	 * `groups`, or both. Only ids the host may serve to apps, on this sensor's
	 * port, type-check: an id the host keeps to itself cannot be named.
	 */
	metrics?: readonly MetricIdsFor<C>[];
	/**
	 * Grant groups the app wants whole. The groups are the ones its manifest
	 * `sensors` entry declares; each group's metrics come from the catalog, so
	 * no metric list is needed. Only this sensor's groups type-check.
	 */
	groups?: readonly GroupsOf<C>[];
	/** Feature kinds the app wants as a live stream, asked apart from readings. */
	features?: readonly FeatureKindsFor<C>[];
	/** What the app is doing, for the host's capture indicator (`spot` or `monitor`). */
	intent?: string;
	/** How long the app expects to run, in seconds. */
	durationS?: number;
	/** Small plain values; the host ignores a hint it does not know. */
	hints?: Readonly<Record<string, string | number | boolean>>;
}

export interface ContactlessSession<C extends PortCapability> {
	readonly capability: C;
	/** The latest device state: the host's immediate answer, then its events. */
	readonly deviceState: string;
	/** The open port, or null before it arrives and after it closes. */
	readonly port: PortInfo | null;
	/**
	 * Resolves when the host delivers the port. Rejects with a
	 * `ContactlessError` when the person denies, the device is unavailable or
	 * the grant is revoked, or when the session closes first.
	 */
	readonly ready: Promise<PortInfo>;
	/** Handle one message type of this port; returns the unsubscribe. */
	on<K extends PortMessageType<C>>(
		type: K,
		handler: (message: Extract<ContactlessMessage, { type: K }>) => void,
	): () => void;
	/**
	 * Handle one metric's values, typed by its id and joined with its catalog
	 * entry (unit, range, code label). The id must be one this session asked
	 * for, by itself or through its group; otherwise this throws
	 * `invalid_argument`. Values arrive only once the person granted it.
	 */
	onMetric<Id extends MetricIdsFor<C>>(
		id: Id,
		handler: (reading: MetricReading<Id>) => void,
	): () => void;
	/**
	 * Handle every value of one grant group. The group must be one this
	 * session asked for, or hold a metric it asked for; otherwise this throws
	 * `invalid_argument`. A metric newer than this kit still arrives on
	 * `on("metric", ...)`, never here.
	 */
	onGroup<G extends GroupsOf<C>>(
		group: G,
		handler: (reading: MetricReading<MetricIdsOf<G>>) => void,
	): () => void;
	/** Every device state the host reports for this capability. */
	onDeviceState(listener: (state: DeviceStateInfo) => void): () => void;
	/** See {@link observedAtFor}; uses the current port's clock. */
	observedAt(tMs: number, windowMs?: number): ObservedAt | null;
	/** Closes the port. The host sees the port close and stops the sensor. */
	close(): void;
}

/**
 * Ask the host for a camera or microphone port and handle what it sends.
 *
 * It calls `devices.open` and returns once the host has answered (`prompt` or
 * `acquiring`; the answer never waits for the person). The port arrives later
 * with the `devices.opened` event: wait for `session.ready`, or just register
 * handlers with `session.on` and they start receiving when it does. If the
 * host opens the capability again, the new port replaces the old one.
 *
 * The host's refusals to the request itself (`scope_denied`,
 * `permission_revoked`, `capability_unsupported`, ...) reject this call with
 * the host's own error. Refusals that come as events reject `session.ready`.
 */
export async function openContactless<C extends PortCapability>(
	channel: DeviceChannel,
	options: OpenContactlessOptions<C>,
): Promise<ContactlessSession<C>> {
	const { capability } = options;
	if (options.metrics === undefined && options.groups === undefined) {
		throw new ContactlessError(
			"invalid_argument",
			"name metrics, groups, or both",
		);
	}
	const request: DevicesOpenParams = { capability };
	if (options.metrics !== undefined) request.metrics = [...options.metrics];
	if (options.groups !== undefined) request.groups = [...options.groups];
	if (options.features !== undefined) request.features = [...options.features];
	if (options.intent !== undefined) request.intent = options.intent;
	if (options.durationS !== undefined) request.durationS = options.durationS;
	if (options.hints !== undefined) request.hints = { ...options.hints };
	const session = await openPortSession<ContactlessMessage>(channel, request, {
		kitProtocol: { name: KIT_NAME, version: KIT_VERSION },
		parse: (data) => parseContactlessMessage(data, capability),
		error: (code, message, detail) =>
			new ContactlessError(code, message, detail),
	});
	const askedMetrics = new Set<string>(options.metrics ?? []);
	const askedGroups = new Set<string>(options.groups ?? []);
	const groupOf = (id: string) => metricInfo(id)?.group as string | undefined;
	const onReadings = (
		keep: (reading: MetricReading) => boolean,
		handler: (reading: MetricReading) => void,
	) =>
		session.on("metric", (message) => {
			if (message.type !== "metric") return;
			const reading = toMetricReading(message);
			if (reading && keep(reading)) handler(reading);
		});
	const typed = Object.assign(session, {
		onMetric(id: ContactlessMetricId, handler: (r: MetricReading) => void) {
			const group = groupOf(id);
			if (
				group === undefined ||
				(!askedMetrics.has(id) && !askedGroups.has(group))
			) {
				throw new ContactlessError(
					"invalid_argument",
					`${String(id)} was not asked for on this ${capability} session`,
				);
			}
			return onReadings((r) => r.metricId === id, handler);
		},
		onGroup(group: ContactlessGroup, handler: (r: MetricReading) => void) {
			const asked =
				askedGroups.has(group) ||
				[...askedMetrics].some((id) => groupOf(id) === group);
			if (!asked) {
				throw new ContactlessError(
					"invalid_argument",
					`${String(group)} was not asked for on this ${capability} session`,
				);
			}
			const whole = askedGroups.has(group);
			return onReadings(
				(r) => r.group === group && (whole || askedMetrics.has(r.metricId)),
				handler,
			);
		},
	});
	return typed as unknown as ContactlessSession<C>;
}

export interface LoadCatalogOptions {
	/** Keep only the entries a capability's port carries. */
	capability?: CatalogCapability;
	/** Entries per page, up to `MAX_CATALOG_LIMIT`. */
	pageSize?: number;
	/** Stop with an error after this many pages (default 100). */
	maxPages?: number;
}

export interface LoadedCatalog {
	metrics: CatalogMetric[];
	features: CatalogFeature[];
}

/**
 * Read the host's whole catalog, page by page. Entries this client cannot read
 * are skipped by the page reader; a page that is not a catalog page at all
 * rejects with `invalid_message`, and a cursor the host repeats rejects too, so
 * a broken host cannot hold the app in a loop.
 */
export async function loadCatalog(
	source: DeviceChannel | CatalogChannel,
	options: LoadCatalogOptions = {},
): Promise<LoadedCatalog> {
	const fetchPage: CatalogChannel["list"] =
		"list" in source ? (p) => source.list(p) : (p) => source.catalog(p);
	const limit = clampCatalogLimit(options.pageSize ?? MAX_CATALOG_LIMIT);
	const maxPages = options.maxPages ?? 100;
	const metrics: CatalogMetric[] = [];
	const features: CatalogFeature[] = [];
	const seen = new Set<string>();
	let cursor: string | undefined;
	for (let page = 0; page < maxPages; page++) {
		const raw = await fetchPage(
			cursor === undefined ? { limit } : { limit, cursor },
		);
		const parsed = parseCatalogPage(raw);
		if (!parsed) {
			throw new ContactlessError(
				"invalid_message",
				"the host sent a bad catalog page",
			);
		}
		metrics.push(...parsed.metrics);
		features.push(...parsed.features);
		if (!parsed.nextCursor) {
			const wanted = options.capability;
			return wanted === undefined
				? { metrics, features }
				: {
						metrics: metrics.filter((m) => m.capability === wanted),
						features: features.filter((f) => f.capability === wanted),
					};
		}
		if (seen.has(parsed.nextCursor)) {
			throw new ContactlessError(
				"invalid_message",
				"the host repeated a catalog cursor",
			);
		}
		seen.add(parsed.nextCursor);
		cursor = parsed.nextCursor;
	}
	throw new ContactlessError(
		"invalid_message",
		`the catalog is longer than ${maxPages} pages`,
	);
}
