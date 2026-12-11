/**
 * The app manifest: what an app declares it needs. The host holds the
 * manifest from the app's registration and is the authority on it; an app
 * never sends its own manifest at runtime, and the hello reply tells the app
 * what it was granted.
 */
import { reportDeclarationIssues } from "./appReports";
import type { ReportDeclarationV1 } from "./appReports";
import { isRecordDataClass } from "./dataClasses";
import type { RecordDataClass } from "./dataClasses";
import { isPlainObject, unknownKeys } from "./json";
import type { Validation } from "./json";
import { isCollectionName } from "./records";
import { isProtocolVersionList } from "./version";

export const MANIFEST_SCHEMA = "elata.app-manifest/v1" as const;

export const MANIFEST_SCOPES = Object.freeze([
	/** Store and read the app's own records in its declared collections. */
	"records",
	/** Ask the shell to show its cross-device sync prompt. */
	"sync.request",
	/** Report values for the metrics declared under `reports`; stored labeled app-reported. */
	"observations.report",
] as const);

export type ManifestScope = (typeof MANIFEST_SCOPES)[number];

/**
 * Scope names held back for later, so a package that needs one can arrive
 * without a protocol change. A manifest may not ask for them yet.
 *
 * - `wearables.read`: read the person's wearable observations, for a future
 *   developer-facing wearables package.
 */
export const RESERVED_SCOPES = Object.freeze(["wearables.read"] as const);
export type ReservedScope = (typeof RESERVED_SCOPES)[number];

export function isReservedScope(value: unknown): value is ReservedScope {
	return (
		typeof value === "string" &&
		(RESERVED_SCOPES as readonly string[]).includes(value)
	);
}

/** How copies of a record merge across devices. */
export type MergeRule = "append" | "lww";

export interface CollectionDeclarationV1 {
	name: string;
	dataClass: RecordDataClass;
	merge: MergeRule;
}

export interface AppManifestV1 {
	schema: typeof MANIFEST_SCHEMA;
	protocol: { versions: number[] };
	scopes: ManifestScope[];
	collections: CollectionDeclarationV1[];
	/** The metrics the app may report (needs the `observations.report` scope). */
	reports?: ReportDeclarationV1[];
}

export function isManifestScope(value: unknown): value is ManifestScope {
	return (
		typeof value === "string" &&
		(MANIFEST_SCOPES as readonly string[]).includes(value)
	);
}

export function validateManifest(value: unknown): Validation<AppManifestV1> {
	if (!isPlainObject(value)) return { ok: false, issues: ["not an object"] };
	const issues: string[] = [];
	if (value.schema !== MANIFEST_SCHEMA)
		issues.push(`schema must be ${MANIFEST_SCHEMA}`);
	for (const key of unknownKeys(value, [
		"schema",
		"protocol",
		"scopes",
		"collections",
		"reports",
	]))
		issues.push(`unknown field: ${key}`);

	const protocol = value.protocol;
	if (!isPlainObject(protocol) || !isProtocolVersionList(protocol.versions))
		issues.push("protocol.versions must list positive integers");

	const scopes = value.scopes;
	if (!Array.isArray(scopes)) {
		issues.push("scopes must be an array");
	} else {
		for (const s of scopes)
			if (isReservedScope(s))
				issues.push(`scope ${s} is reserved and cannot be requested yet`);
			else if (!isManifestScope(s)) issues.push(`unknown scope: ${String(s)}`);
		if (new Set(scopes).size !== scopes.length) issues.push("scopes repeat");
	}

	const collections = value.collections;
	if (!Array.isArray(collections)) {
		issues.push("collections must be an array");
	} else {
		const names = new Set<string>();
		for (const c of collections) {
			if (!isPlainObject(c)) {
				issues.push("collection must be an object");
				continue;
			}
			if (!isCollectionName(c.name))
				issues.push(`bad collection name: ${String(c.name)}`);
			else if (names.has(c.name)) issues.push(`repeated collection: ${c.name}`);
			else names.add(c.name);
			if (!isRecordDataClass(c.dataClass))
				issues.push(
					`collection ${String(c.name)}: dataClass must be 1, 2 or "public"`,
				);
			if (c.merge !== "append" && c.merge !== "lww")
				issues.push(
					`collection ${String(c.name)}: merge must be append or lww`,
				);
			for (const key of unknownKeys(c, ["name", "dataClass", "merge"]))
				issues.push(`collection ${String(c.name)}: unknown field ${key}`);
		}
		if (
			collections.length > 0 &&
			Array.isArray(scopes) &&
			!scopes.includes("records")
		)
			issues.push("declaring collections needs the records scope");
	}

	const reportScope =
		Array.isArray(scopes) && scopes.includes("observations.report");
	if (value.reports !== undefined) {
		issues.push(...reportDeclarationIssues(value.reports));
		if (!reportScope)
			issues.push("declaring reports needs the observations.report scope");
	} else if (reportScope) {
		issues.push("the observations.report scope needs reports to declare");
	}

	return issues.length
		? { ok: false, issues }
		: { ok: true, value: value as unknown as AppManifestV1 };
}
