/**
 * Types and a tolerant reader for the catalog the host serves with
 * `catalog.list`. The catalog is the only source of metric ids, labels and
 * feature kinds: this package holds no metric id list, so a new metric needs
 * no release of the client.
 */

/** Largest page the host serves. Ask for less; the host may return fewer. */
export const MAX_CATALOG_LIMIT = 500;

/**
 * The sensor an entry needs, which tells an app which port to open. Open
 * vocabulary: `camera` and `microphone` today, more device capabilities later.
 * Read it from here; never infer it from the id or a group-name prefix.
 */
export type CatalogCapability = "camera" | "microphone" | (string & {});

export interface CatalogMetric {
	id: string;
	version: number;
	capability: CatalogCapability;
	/** Null means dimensionless. */
	unit: string | null;
	group: string;
	measurementClass?: string;
	evidenceBasis?: string;
	status?: string;
	claimLevel?: string;
	finding?: string;
	labels?: string[];
}

/** Names for one axis of a feature's `shape`, in the order of that axis. */
export interface AxisLabels {
	axis: number;
	names: string[];
}

export interface CatalogFeature {
	kind: string;
	kindVersion: number;
	capability: CatalogCapability;
	group: string;
	/** Dimensions of one frame of values, for example `[52]` or `[33, 4]`. */
	shape: number[];
	labels?: AxisLabels[];
}

export interface CatalogRequest {
	limit?: number;
	cursor?: string;
}

export interface CatalogPage {
	metrics: CatalogMetric[];
	features: CatalogFeature[];
	/** Present when more entries remain; pass it back as `cursor`. */
	nextCursor?: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
	typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string =>
	typeof v === "string" && v.length > 0;
const version = (v: unknown): v is number =>
	typeof v === "number" && Number.isInteger(v) && v >= 1;

function optString(raw: Obj, key: string): string | undefined {
	return nonEmpty(raw[key]) ? (raw[key] as string) : undefined;
}
function readLabels(v: unknown): string[] | undefined {
	return Array.isArray(v) && v.every(nonEmpty) ? v.slice() : undefined;
}
function readAxisLabels(v: unknown, rank: number): AxisLabels[] | undefined {
	if (!Array.isArray(v)) return undefined;
	const out: AxisLabels[] = [];
	for (const entry of v) {
		if (!isObj(entry)) return undefined;
		const { axis } = entry;
		const names = readLabels(entry.names);
		if (
			typeof axis !== "number" ||
			!Number.isInteger(axis) ||
			axis < 0 ||
			axis >= rank ||
			!names
		) {
			return undefined;
		}
		out.push({ axis, names });
	}
	return out;
}

export function readCatalogMetric(v: unknown): CatalogMetric | null {
	if (
		!isObj(v) ||
		!nonEmpty(v.id) ||
		!version(v.version) ||
		!nonEmpty(v.capability) ||
		(v.unit !== null && typeof v.unit !== "string") ||
		!nonEmpty(v.group)
	) {
		return null;
	}
	const out: CatalogMetric = {
		id: v.id,
		version: v.version,
		capability: v.capability,
		unit: v.unit,
		group: v.group,
	};
	for (const key of [
		"measurementClass",
		"evidenceBasis",
		"status",
		"claimLevel",
		"finding",
	] as const) {
		const s = optString(v, key);
		if (s !== undefined) out[key] = s;
	}
	const labels = readLabels(v.labels);
	if (labels) out.labels = labels;
	return out;
}

export function readCatalogFeature(v: unknown): CatalogFeature | null {
	if (
		!isObj(v) ||
		!nonEmpty(v.kind) ||
		!version(v.kindVersion) ||
		!nonEmpty(v.capability) ||
		!nonEmpty(v.group) ||
		!Array.isArray(v.shape) ||
		v.shape.length === 0 ||
		!v.shape.every((n) => Number.isInteger(n) && n > 0)
	) {
		return null;
	}
	const out: CatalogFeature = {
		kind: v.kind,
		kindVersion: v.kindVersion,
		capability: v.capability,
		group: v.group,
		shape: v.shape.slice(),
	};
	const labels = readAxisLabels(v.labels, v.shape.length);
	if (labels) out.labels = labels;
	return out;
}

/**
 * Read a `catalog.list` result. Entries that are malformed are skipped, so
 * one bad entry never hides the rest. Returns `null` when the result is not
 * an object at all.
 */
export function parseCatalogPage(data: unknown): CatalogPage | null {
	if (!isObj(data)) return null;
	const metrics = Array.isArray(data.metrics)
		? data.metrics.map(readCatalogMetric).filter((m) => m !== null)
		: [];
	const features = Array.isArray(data.features)
		? data.features.map(readCatalogFeature).filter((f) => f !== null)
		: [];
	const page: CatalogPage = {
		metrics: metrics as CatalogMetric[],
		features: features as CatalogFeature[],
	};
	if (nonEmpty(data.nextCursor)) page.nextCursor = data.nextCursor;
	return page;
}

/** Clamp a requested page size into the range the host accepts. */
export function clampCatalogLimit(limit: number | undefined): number {
	if (limit === undefined || !Number.isFinite(limit)) return MAX_CATALOG_LIMIT;
	return Math.min(MAX_CATALOG_LIMIT, Math.max(1, Math.floor(limit)));
}

/** One grant group and what the catalog puts in it. */
export interface CatalogGroup {
	group: string;
	/** The sensor whose port carries the group's metrics, when they agree. */
	capability?: CatalogCapability;
	metrics: CatalogMetric[];
	features: CatalogFeature[];
}

/**
 * Sort a catalog's entries into their grant groups, in the order each group
 * first appears. An app builds its permission request from this (every group
 * of a capability, for example) without naming a single metric, so a metric
 * the host adds to a group needs no change in the app.
 */
export function groupCatalog(entries: {
	metrics: readonly CatalogMetric[];
	features?: readonly CatalogFeature[];
}): CatalogGroup[] {
	const groups = new Map<
		string,
		{
			capabilities: Set<string>;
			metrics: CatalogMetric[];
			features: CatalogFeature[];
		}
	>();
	const slot = (group: string, capability: CatalogCapability) => {
		let g = groups.get(group);
		if (!g) {
			g = { capabilities: new Set(), metrics: [], features: [] };
			groups.set(group, g);
		}
		g.capabilities.add(capability);
		return g;
	};
	for (const m of entries.metrics) slot(m.group, m.capability).metrics.push(m);
	for (const f of entries.features ?? [])
		slot(f.group, f.capability).features.push(f);
	return [...groups].map(([group, g]) => {
		const out: CatalogGroup = {
			group,
			metrics: g.metrics,
			features: g.features,
		};
		if (g.capabilities.size === 1) out.capability = [...g.capabilities][0];
		return out;
	});
}
