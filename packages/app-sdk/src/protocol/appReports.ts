/**
 * App-reported values. An app may report
 * values for the metrics its manifest declares under `reports`, through the
 * `observations.report` op. The host turns each one into a
 * `MetricObservationV1` labeled `app-reported` with the app's id, which the
 * app never supplies and cannot forge. Scores leave these values out unless a
 * score's definition lists the app with a capped weight.
 *
 * The host builds the observation with {@link appReportedObservation}, so
 * every host (the platform broker, `app-sdk/dev`) stores the same thing.
 */
import { isPlainObject, unknownKeys } from "./json";
import type { Validation } from "./json";
import { OBSERVATION_SCHEMA, PROVENANCE_SCHEMA } from "./observation";
import type { MetricObservationV1 } from "./observation";
import { isRecordId } from "./records";

/** A metric an app may report, as its manifest declares it. */
export interface ReportDeclarationV1 {
	metricId: string;
	/** The unit of every value reported for it, or null when unitless. */
	unit: string | null;
}

/** One value as the app sends it. */
export interface AppObservationInputV1 {
	/** The app's own id for this value (record-id rules); reporting it again replaces it. */
	id: string;
	metricId: string;
	value: number;
	/** UTC epoch ms; `endUtcMs` defaults to `startUtcMs`. */
	startUtcMs: number;
	endUtcMs?: number;
	/** Minutes east of UTC in effect at the reading. */
	tzOffsetMinutes: number;
	/** 0..1; defaults to 1. */
	quality?: number;
	/** 0..1, the app's own confidence. */
	confidence?: number;
}

export const APP_REPORT_LIMITS = Object.freeze({
	/** Values per `observations.report` call. */
	maxPerCall: 100,
	/** Metrics one manifest may declare. */
	maxDeclarations: 32,
	maxMetricIdLength: 96,
	maxUnitLength: 32,
});

/** Dotted lowercase names: `affect.calm`, `game.reaction_ms`. */
const METRIC_ID = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

export function isReportableMetricId(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length <= APP_REPORT_LIMITS.maxMetricIdLength &&
		METRIC_ID.test(value)
	);
}

export function reportDeclarationIssues(value: unknown): string[] {
	if (!Array.isArray(value)) return ["reports must be an array"];
	const issues: string[] = [];
	if (value.length > APP_REPORT_LIMITS.maxDeclarations)
		issues.push(
			`reports may declare at most ${APP_REPORT_LIMITS.maxDeclarations} metrics`,
		);
	const seen = new Set<string>();
	for (const d of value) {
		if (!isPlainObject(d)) {
			issues.push("a report declaration must be an object");
			continue;
		}
		if (!isReportableMetricId(d.metricId))
			issues.push(`bad report metricId: ${String(d.metricId)}`);
		else if (seen.has(d.metricId))
			issues.push(`repeated report metric: ${d.metricId}`);
		else seen.add(d.metricId);
		if (
			!(
				d.unit === null ||
				(typeof d.unit === "string" &&
					d.unit.length > 0 &&
					d.unit.length <= APP_REPORT_LIMITS.maxUnitLength)
			)
		)
			issues.push(
				`report ${String(d.metricId)}: unit must be a short string or null`,
			);
		for (const key of unknownKeys(d, ["metricId", "unit"]))
			issues.push(`report ${String(d.metricId)}: unknown field ${key}`);
	}
	return issues;
}

const MAX_TZ = 14 * 60;
const epochMs = (v: unknown): v is number =>
	typeof v === "number" && Number.isInteger(v) && v >= 0;
const unit01 = (v: unknown) =>
	typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;

export function validateAppObservationInput(
	value: unknown,
): Validation<AppObservationInputV1> {
	if (!isPlainObject(value)) return { ok: false, issues: ["not an object"] };
	const issues: string[] = [];
	if (!isRecordId(value.id)) issues.push("bad id");
	if (!isReportableMetricId(value.metricId)) issues.push("bad metricId");
	if (typeof value.value !== "number" || !Number.isFinite(value.value))
		issues.push("value must be a finite number");
	if (!epochMs(value.startUtcMs))
		issues.push("startUtcMs must be integer epoch ms");
	if (value.endUtcMs !== undefined) {
		if (!epochMs(value.endUtcMs))
			issues.push("endUtcMs must be integer epoch ms");
		else if (epochMs(value.startUtcMs) && value.endUtcMs < value.startUtcMs)
			issues.push("endUtcMs is before startUtcMs");
	}
	if (
		typeof value.tzOffsetMinutes !== "number" ||
		!Number.isInteger(value.tzOffsetMinutes) ||
		Math.abs(value.tzOffsetMinutes) > MAX_TZ
	)
		issues.push("tzOffsetMinutes must be whole minutes within 14 hours of UTC");
	if (value.quality !== undefined && !unit01(value.quality))
		issues.push("quality must be within 0..1");
	if (value.confidence !== undefined && !unit01(value.confidence))
		issues.push("confidence must be within 0..1");
	for (const key of unknownKeys(value, [
		"id",
		"metricId",
		"value",
		"startUtcMs",
		"endUtcMs",
		"tzOffsetMinutes",
		"quality",
		"confidence",
	]))
		issues.push(`unknown field: ${key}`);
	return issues.length
		? { ok: false, issues }
		: { ok: true, value: value as unknown as AppObservationInputV1 };
}

/** The observation id a host files an app report under: stable per app and app-chosen id. */
export function appReportedObservationId(appId: string, id: string): string {
	return `app:${appId}:${id}`;
}

/**
 * Host side: the stored observation for one validated report. `appId` is the
 * app's id as the host knows it (`App.id`), never a value from the app.
 */
export function appReportedObservation(
	appId: string,
	input: AppObservationInputV1,
	declaration: ReportDeclarationV1,
	computedAtMs: number,
): MetricObservationV1 {
	const observation: MetricObservationV1 = {
		schema: OBSERVATION_SCHEMA,
		observationId: appReportedObservationId(appId, input.id),
		metricId: input.metricId,
		metricVersion: "1",
		source: { kind: "app-reported", appId },
		observedAt: {
			startUtcMs: input.startUtcMs,
			endUtcMs: input.endUtcMs ?? input.startUtcMs,
			tzOffsetMinutes: input.tzOffsetMinutes,
		},
		unit: declaration.unit,
		value: input.value,
		quality: input.quality ?? 1,
		coverage: 1,
		evidenceBasis: "exploratory",
		measurementClass: "product-composite",
		provenance: {
			schema: PROVENANCE_SCHEMA,
			engine: "sdk-persisted",
			algorithm: "app-report@1",
			configId: appId,
			packageVersion: "app",
			inputStreamIds: [],
			computedAtEpochMs: computedAtMs,
		},
	};
	if (input.confidence !== undefined) observation.confidence = input.confidence;
	return observation;
}
