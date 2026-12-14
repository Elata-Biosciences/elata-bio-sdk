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

/**
 * The sensors a host may offer through `devices.open`. The same words name the
 * `capability` of a device port and the kind of device a reading came from.
 * Open at the wire (`DeviceCapability`), closed here: a manifest can only ask
 * for a sensor this list names.
 */
export const SENSOR_CAPABILITIES = Object.freeze([
	"camera",
	"microphone",
	"interaction",
	"headband",
	"body-sensor",
] as const);
export type SensorCapability = (typeof SENSOR_CAPABILITIES)[number];

export function isSensorCapability(value: unknown): value is SensorCapability {
	return (
		typeof value === "string" &&
		(SENSOR_CAPABILITIES as readonly string[]).includes(value)
	);
}

export const MANIFEST_SCOPES = Object.freeze([
	/** Store and read the app's own records in its declared collections. */
	"records",
	/** Ask the shell to show its cross-device sync prompt. */
	"sync.request",
	/** Report values for the metrics declared under `reports`; stored labeled app-reported. */
	"observations.report",
] as const);

/**
 * The scope that lets an app open one sensor. Each is reserved until the host
 * feature behind it ships, so a manifest cannot ask for one yet unless the
 * validator or the dev host is told to enable it.
 */
export const SENSOR_SCOPES = Object.freeze([
	/** Open the camera port; needs a `sensors` entry for `camera`. */
	"camera.read",
	/** Open the microphone port; needs a `sensors` entry for `microphone`. */
	"microphone.read",
	/** Open the interaction (task) port; needs a `sensors` entry for `interaction`. */
	"interaction.read",
	/** Open a headband port; needs a `sensors` entry for `headband`. */
	"headband.read",
	/** Open a body-sensor port; needs a `sensors` entry for `body-sensor`. */
	"body-sensor.read",
] as const);
export type SensorScope = (typeof SENSOR_SCOPES)[number];

/**
 * Scope names held back for later, so a package that needs one can arrive
 * without a protocol change. A manifest may not ask for them yet; pass them
 * in `enableReserved` to `validateManifest` (or the dev host) to try one early.
 *
 * - the sensor scopes: each opens when the host feature behind it ships.
 * - `wearables.read`: read the person's wearable observations, for a future
 *   developer-facing wearables package.
 */
export const RESERVED_SCOPES = Object.freeze([
	...SENSOR_SCOPES,
	"wearables.read",
] as const);
export type ReservedScope = (typeof RESERVED_SCOPES)[number];

/** Every scope a manifest or a host reply can carry. */
export type ManifestScope = (typeof MANIFEST_SCOPES)[number] | ReservedScope;

/** The scope that lets an app open one sensor. */
export function sensorScope(capability: SensorCapability): SensorScope {
	return `${capability}.read` as SensorScope;
}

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

/**
 * One sensor an app asks for. `groups` are catalog grant groups (`camera.heart`
 * and so on) and never scopes; which metric sits in which group comes from the
 * host's catalog, so this protocol holds no group or metric list. `features`
 * are catalog feature kinds the app wants as a live stream, each asked for
 * separately from the readings. `purpose` is the sentence the person reads in
 * the permission prompt.
 */
export interface SensorDeclarationV1 {
	capability: SensorCapability;
	groups: string[];
	features?: string[];
	purpose: string;
}

export const SENSOR_LIMITS = Object.freeze({
	maxGroups: 32,
	maxFeatures: 32,
	maxNameLength: 64,
	maxPurposeLength: 240,
});

/** A catalog group name or feature kind: lowercase words joined by dots. */
const CATALOG_NAME = /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)*$/;

export function isCatalogName(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length <= SENSOR_LIMITS.maxNameLength &&
		CATALOG_NAME.test(value)
	);
}

function nameListIssues(
	label: string,
	list: unknown,
	max: number,
	allowEmpty: boolean,
): string[] {
	if (!Array.isArray(list)) return [`${label} must be an array`];
	const issues: string[] = [];
	if (!allowEmpty && list.length === 0)
		issues.push(`${label} must not be empty`);
	if (list.length > max) issues.push(`${label} lists more than ${max}`);
	if (!list.every(isCatalogName)) issues.push(`${label} has a bad name`);
	if (new Set(list).size !== list.length) issues.push(`${label} repeat`);
	return issues;
}

export function sensorDeclarationIssues(value: unknown): string[] {
	if (!Array.isArray(value)) return ["sensors must be an array"];
	const issues: string[] = [];
	const seen = new Set<string>();
	for (const s of value) {
		if (!isPlainObject(s)) {
			issues.push("sensor must be an object");
			continue;
		}
		const label = `sensor ${String(s.capability)}`;
		if (!isSensorCapability(s.capability))
			issues.push(`${label}: unknown capability`);
		else if (seen.has(s.capability))
			issues.push(`repeated sensor: ${s.capability}`);
		else seen.add(s.capability);
		issues.push(
			...nameListIssues(
				`${label}: groups`,
				s.groups,
				SENSOR_LIMITS.maxGroups,
				false,
			),
		);
		if (s.features !== undefined)
			issues.push(
				...nameListIssues(
					`${label}: features`,
					s.features,
					SENSOR_LIMITS.maxFeatures,
					true,
				),
			);
		if (
			typeof s.purpose !== "string" ||
			s.purpose.trim().length === 0 ||
			s.purpose.length > SENSOR_LIMITS.maxPurposeLength
		)
			issues.push(
				`${label}: purpose must be 1 to ${SENSOR_LIMITS.maxPurposeLength} characters`,
			);
		for (const key of unknownKeys(s, [
			"capability",
			"groups",
			"features",
			"purpose",
		]))
			issues.push(`${label}: unknown field ${key}`);
	}
	return issues;
}

export interface AppManifestV1 {
	schema: typeof MANIFEST_SCHEMA;
	protocol: { versions: number[] };
	scopes: ManifestScope[];
	collections: CollectionDeclarationV1[];
	/** The metrics the app may report (needs the `observations.report` scope). */
	reports?: ReportDeclarationV1[];
	/** The sensors the app may open; each needs its `<capability>.read` scope. */
	sensors?: SensorDeclarationV1[];
}

/** A scope this client can read: an active one or a reserved one a host may already grant. */
export function isManifestScope(value: unknown): value is ManifestScope {
	return (
		typeof value === "string" &&
		((MANIFEST_SCOPES as readonly string[]).includes(value) ||
			(RESERVED_SCOPES as readonly string[]).includes(value))
	);
}

export interface ValidateManifestOptions {
	/** Reserved scopes this host already serves; a manifest may ask for them. */
	enableReserved?: readonly ReservedScope[];
}

export function validateManifest(
	value: unknown,
	options: ValidateManifestOptions = {},
): Validation<AppManifestV1> {
	const enabled = new Set<string>(options.enableReserved ?? []);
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
		"sensors",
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
			if (isReservedScope(s)) {
				if (!enabled.has(s))
					issues.push(`scope ${s} is reserved and cannot be requested yet`);
			} else if (!isManifestScope(s))
				issues.push(`unknown scope: ${String(s)}`);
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

	// Each sensor needs its scope, and each sensor scope needs its declaration.
	const declared = new Set<string>();
	if (value.sensors !== undefined) {
		issues.push(...sensorDeclarationIssues(value.sensors));
		if (Array.isArray(value.sensors))
			for (const s of value.sensors)
				if (isPlainObject(s) && isSensorCapability(s.capability)) {
					declared.add(s.capability);
					if (
						Array.isArray(scopes) &&
						!scopes.includes(sensorScope(s.capability))
					)
						issues.push(
							`declaring a ${s.capability} sensor needs the ${sensorScope(s.capability)} scope`,
						);
				}
	}
	if (Array.isArray(scopes))
		for (const c of SENSOR_CAPABILITIES)
			if (scopes.includes(sensorScope(c)) && !declared.has(c))
				issues.push(
					`the ${sensorScope(c)} scope needs a ${c} sensor to declare`,
				);

	return issues.length
		? { ok: false, issues }
		: { ok: true, value: value as unknown as AppManifestV1 };
}
