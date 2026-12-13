/**
 * MetricObservationV1, extended for L0. Starts from the shape in
 * `@elata-biosciences/biosignal-analytics` (`src/registry/types.ts`) and adds,
 * as required fields from protocol v1:
 *
 * - `exclusionReason` whenever `value` is null (and never otherwise), so a
 *   withheld value always says why;
 * - `evidenceBasis`, a fixed vocabulary of how a value was established, plus
 *   `unknown`;
 * - `measurementClass`, required, plus `unknown`.
 *
 * The protocol also adds, also required:
 *
 * - `source`: what produced the value (camera, EEG, PPG, microphone, a
 *   wearable and its provider, a self-report, or an app), with the recording
 *   device's opaque id and model where relevant. Values an app reports are
 *   `app-reported`, name the app, and are kept out of every score unless the
 *   score's definition lists them with a capped weight (see `comparability.ts`).
 * - `observedAt`: UTC start and end in epoch milliseconds plus the device's
 *   time zone offset at the reading, so every device files the reading under
 *   the same local day (see {@link observationDay}).
 * - `dailyValue`, only on wearable daily summaries: the provider's own date.
 *
 * `sessionId` and the session-relative window are now optional together, since
 * a wearable summary or an app report has no session.
 *
 * `unknown` exists for legacy data only; new producers must state a real
 * value. The other envelope fields (`baseline`, `flags`,
 * `subjectTrackId`, `producerId`, `producerSeq`) arrive later as optional
 * fields.
 */
import { isPlainObject } from "./json";
import type { Validation } from "./json";

export const OBSERVATION_SCHEMA = "elata.metric-observation/v1" as const;
export const PROVENANCE_SCHEMA = "elata.provenance/v1" as const;

/** How a value was established. A public interface: the values are fixed. */
export const EVIDENCE_BASES = Object.freeze([
	"direct-observable",
	"behavior-annotated",
	"observer-annotated",
	"self-report-correlated",
	"physiology-correlated",
	"clinical-reference-correlated",
	"exploratory",
] as const);
export type EvidenceBasis = (typeof EVIDENCE_BASES)[number] | "unknown";

export const MEASUREMENT_CLASSES = Object.freeze([
	"measured",
	"derived-deterministic",
	"model-inferred",
	"product-composite",
] as const);
export type MeasurementClass = (typeof MEASUREMENT_CLASSES)[number] | "unknown";

export const EXCLUSION_REASONS = Object.freeze([
	"insufficient_window",
	"quality_gate_failed",
	"insufficient_baseline",
	"no_activation_detected",
	"inputs_missing",
	"algorithm_error",
] as const);
export type ExclusionReason = (typeof EXCLUSION_REASONS)[number];

export const ENGINE_KINDS = Object.freeze([
	"wasm",
	"ts",
	"onnx",
	"duckdb",
	"session-recorder",
	"sdk-persisted",
] as const);
export type EngineKind = (typeof ENGINE_KINDS)[number];

/** What produced an observation. `unknown` is for legacy data only. */
export const SOURCE_KINDS = Object.freeze([
	"camera",
	"eeg",
	"ppg",
	"microphone",
	"interaction",
	"wearable",
	"self-report",
	"app-reported",
] as const);
export type SourceKind = (typeof SOURCE_KINDS)[number] | "unknown";

export interface ObservationSourceV1 {
	kind: SourceKind;
	/** Wearables only, and required there: the provider (`oura`, `garmin`, ...). */
	provider?: string;
	/** The device's model, where known (`Muse S`, `Pixel 8`, `Oura Ring Gen3`). */
	deviceModel?: string;
	/** The recording device's opaque random id from the device list. Never a hardware id. */
	deviceId?: string;
	/** `app-reported` only, and required there: the reporting app's `App.id`. */
	appId?: string;
}

/** When the reading was taken: UTC, plus the device's offset at that moment. */
export interface ObservedAtV1 {
	startUtcMs: number;
	endUtcMs: number;
	/** Minutes east of UTC in effect at the reading (UTC+5:30 is 330). */
	tzOffsetMinutes: number;
}

/** A wearable's daily summary keeps its provider's date. */
export interface DailyValueV1 {
	/** `YYYY-MM-DD`, as the provider dated it. */
	providerDate: string;
}

/** `name@version` identity of a concrete algorithm implementation. */
export type AlgorithmId = `${string}@${number}`;

export interface ProvenanceV1 {
	schema: typeof PROVENANCE_SCHEMA;
	engine: EngineKind;
	algorithm: AlgorithmId;
	configId: string;
	packageVersion: string;
	wasmVersion?: string;
	modelSha256?: string;
	inputStreamIds: readonly string[];
	inputMetricVersions?: Readonly<Record<string, string>>;
	/** Wall clock, provenance only; session time stays relative microseconds. */
	computedAtEpochMs: number;
}

interface ObservationBase {
	schema: typeof OBSERVATION_SCHEMA;
	observationId: string;
	/** With the window below, only on values computed from a recorded session. */
	sessionId?: string;
	metricId: string;
	metricVersion: string;
	streamId?: string;
	channel?: string;
	/** Session-relative integer microseconds; present exactly when `sessionId` is. */
	windowStartUs?: number;
	windowEndUs?: number;
	source: ObservationSourceV1;
	observedAt: ObservedAtV1;
	dailyValue?: DailyValueV1;
	unit: string | null;
	/** 0..1 fitness of the input for this metric. */
	quality: number;
	/** 0..1 valid-input fraction of the window. */
	coverage: number;
	/** 0..1 model or calibration confidence; never a stand-in for quality. */
	confidence?: number;
	evidenceBasis: EvidenceBasis;
	measurementClass: MeasurementClass;
	provenance: ProvenanceV1;
}

/** A value either exists, or is withheld with its reason. Never both. */
export type MetricObservationV1 =
	| (ObservationBase & { value: number; exclusionReason?: undefined })
	| (ObservationBase & { value: null; exclusionReason: ExclusionReason });

const ALGORITHM_PATTERN = /^.+@\d+$/;
const OPAQUE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Real offsets run from UTC-12:00 to UTC+14:00. */
const MAX_TZ_OFFSET_MINUTES = 14 * 60;

const includes = (list: readonly string[], v: unknown): boolean =>
	typeof v === "string" && list.includes(v);
const nonEmpty = (v: unknown): boolean => typeof v === "string" && v.length > 0;
const unit01 = (v: unknown): boolean =>
	typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
const micros = (v: unknown): v is number =>
	typeof v === "number" && Number.isInteger(v) && v >= 0;

function provenanceIssues(p: unknown): string[] {
	if (!isPlainObject(p)) return ["provenance must be an object"];
	const issues: string[] = [];
	if (p.schema !== PROVENANCE_SCHEMA) issues.push("provenance.schema");
	if (!includes(ENGINE_KINDS, p.engine)) issues.push("provenance.engine");
	if (typeof p.algorithm !== "string" || !ALGORITHM_PATTERN.test(p.algorithm))
		issues.push("provenance.algorithm must be name@version");
	if (!nonEmpty(p.configId)) issues.push("provenance.configId");
	if (!nonEmpty(p.packageVersion)) issues.push("provenance.packageVersion");
	if (!Array.isArray(p.inputStreamIds) || !p.inputStreamIds.every(nonEmpty))
		issues.push("provenance.inputStreamIds");
	if (!micros(p.computedAtEpochMs)) issues.push("provenance.computedAtEpochMs");
	return issues;
}

function isCalendarDate(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const m = DATE_PATTERN.exec(value);
	if (!m) return false;
	const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
	const t = new Date(Date.UTC(y, mo - 1, d));
	return (
		t.getUTCFullYear() === y &&
		t.getUTCMonth() === mo - 1 &&
		t.getUTCDate() === d
	);
}

const shortText = (v: unknown): boolean =>
	typeof v === "string" && v.length > 0 && v.length <= 128;

const SOURCE_KEYS = ["kind", "provider", "deviceModel", "deviceId", "appId"];

function sourceIssues(s: unknown): string[] {
	if (!isPlainObject(s)) return ["source must be an object"];
	const issues: string[] = [];
	if (!(s.kind === "unknown" || includes(SOURCE_KINDS, s.kind)))
		issues.push("source.kind is required");
	if (s.kind === "wearable") {
		if (!shortText(s.provider))
			issues.push("a wearable source needs its provider");
	} else if (s.provider !== undefined) {
		issues.push("only a wearable source has a provider");
	}
	if (s.kind === "app-reported") {
		if (typeof s.appId !== "string" || !OPAQUE_ID_PATTERN.test(s.appId))
			issues.push("an app-reported source needs the app's id");
	} else if (s.appId !== undefined) {
		issues.push("only an app-reported source names an app");
	}
	if (s.deviceModel !== undefined && !shortText(s.deviceModel))
		issues.push("source.deviceModel");
	if (
		s.deviceId !== undefined &&
		!(typeof s.deviceId === "string" && OPAQUE_ID_PATTERN.test(s.deviceId))
	)
		issues.push("source.deviceId must be an opaque id");
	for (const key of Object.keys(s))
		if (!SOURCE_KEYS.includes(key)) issues.push(`source: unknown field ${key}`);
	return issues;
}

function observedAtIssues(t: unknown): string[] {
	if (!isPlainObject(t)) return ["observedAt must be an object"];
	const issues: string[] = [];
	if (!micros(t.startUtcMs) || !micros(t.endUtcMs))
		issues.push("observedAt times must be non-negative integer epoch ms");
	else if (t.endUtcMs < t.startUtcMs)
		issues.push("observedAt ends before it starts");
	if (
		typeof t.tzOffsetMinutes !== "number" ||
		!Number.isInteger(t.tzOffsetMinutes) ||
		Math.abs(t.tzOffsetMinutes) > MAX_TZ_OFFSET_MINUTES
	)
		issues.push(
			"observedAt.tzOffsetMinutes must be whole minutes within 14 hours of UTC",
		);
	return issues;
}

export function validateMetricObservation(
	value: unknown,
): Validation<MetricObservationV1> {
	if (!isPlainObject(value)) return { ok: false, issues: ["not an object"] };
	const o = value;
	const issues: string[] = [];
	if (o.schema !== OBSERVATION_SCHEMA)
		issues.push(`schema must be ${OBSERVATION_SCHEMA}`);
	for (const key of ["observationId", "metricId", "metricVersion"])
		if (!nonEmpty(o[key])) issues.push(`${key} must be a non-empty string`);
	for (const key of ["streamId", "channel"])
		if (o[key] !== undefined && !nonEmpty(o[key])) issues.push(`${key}`);
	const sessionParts = [o.sessionId, o.windowStartUs, o.windowEndUs].filter(
		(v) => v !== undefined,
	).length;
	if (sessionParts === 3) {
		if (!nonEmpty(o.sessionId))
			issues.push("sessionId must be a non-empty string");
		if (!micros(o.windowStartUs) || !micros(o.windowEndUs))
			issues.push("window bounds must be non-negative integer microseconds");
		else if (o.windowEndUs < o.windowStartUs)
			issues.push("window ends before it starts");
	} else if (sessionParts !== 0) {
		issues.push("sessionId and the window come together or not at all");
	}
	issues.push(...sourceIssues(o.source));
	issues.push(...observedAtIssues(o.observedAt));
	if (o.dailyValue !== undefined) {
		if (!isPlainObject(o.source) || o.source.kind !== "wearable")
			issues.push("only a wearable reports daily values");
		if (
			!isPlainObject(o.dailyValue) ||
			!isCalendarDate(o.dailyValue.providerDate)
		)
			issues.push("dailyValue.providerDate must be a YYYY-MM-DD date");
	}
	if (o.unit !== null && !nonEmpty(o.unit))
		issues.push("unit must be a string or null");
	if (!unit01(o.quality)) issues.push("quality must be within 0..1");
	if (!unit01(o.coverage)) issues.push("coverage must be within 0..1");
	if (o.confidence !== undefined && !unit01(o.confidence))
		issues.push("confidence must be within 0..1");
	if (
		!(
			o.evidenceBasis === "unknown" || includes(EVIDENCE_BASES, o.evidenceBasis)
		)
	)
		issues.push("evidenceBasis is required");
	if (
		!(
			o.measurementClass === "unknown" ||
			includes(MEASUREMENT_CLASSES, o.measurementClass)
		)
	)
		issues.push("measurementClass is required");
	if (o.value === null) {
		if (!includes(EXCLUSION_REASONS, o.exclusionReason))
			issues.push("a withheld value needs a known exclusionReason");
	} else if (typeof o.value !== "number" || !Number.isFinite(o.value)) {
		issues.push("value must be a finite number or null");
	} else if (o.exclusionReason !== undefined) {
		issues.push("a present value cannot carry an exclusionReason");
	}
	issues.push(...provenanceIssues(o.provenance));
	return issues.length
		? { ok: false, issues }
		: { ok: true, value: value as unknown as MetricObservationV1 };
}

/** Context a legacy observation cannot carry by itself. */
export interface LegacyObservationContext {
	/** What recorded it, when known; otherwise the source is `unknown`. */
	source?: ObservationSourceV1;
	/** The session's UTC start, to turn the session-relative window into UTC. */
	sessionStartUtcMs?: number;
	/** The device's time zone offset when the session ran. */
	tzOffsetMinutes?: number;
}

/**
 * Brings an observation written before the extensions up to the current
 * shape: missing `evidenceBasis`, `measurementClass` and `source` become
 * `unknown`, and `observedAt` is computed from the session's start and offset
 * in `context`. It never invents a time or a withhold reason, so a legacy
 * observation without timing context, or a legacy null without a reason,
 * fails.
 */
export function upgradeLegacyObservation(
	value: unknown,
	context: LegacyObservationContext = {},
): Validation<MetricObservationV1> {
	if (!isPlainObject(value)) return { ok: false, issues: ["not an object"] };
	let observedAt = value.observedAt;
	if (
		observedAt === undefined &&
		micros(context.sessionStartUtcMs) &&
		context.tzOffsetMinutes !== undefined &&
		micros(value.windowStartUs) &&
		micros(value.windowEndUs)
	) {
		observedAt = {
			startUtcMs:
				context.sessionStartUtcMs + Math.floor(value.windowStartUs / 1000),
			endUtcMs: context.sessionStartUtcMs + Math.ceil(value.windowEndUs / 1000),
			tzOffsetMinutes: context.tzOffsetMinutes,
		};
	}
	return validateMetricObservation({
		...value,
		evidenceBasis: value.evidenceBasis ?? "unknown",
		measurementClass: value.measurementClass ?? "unknown",
		source: value.source ?? context.source ?? { kind: "unknown" },
		observedAt,
	});
}

/** True for a value an app reported, which scores exclude unless they list it. */
export function isAppReported(observation: MetricObservationV1): boolean {
	return observation.source.kind === "app-reported";
}

/**
 * The local calendar day (`YYYY-MM-DD`) of a UTC instant under a fixed offset.
 * The offset is the one in effect at the reading, not today's, so travel and
 * daylight saving never move a past reading to another day.
 */
export function localDayOf(utcMs: number, tzOffsetMinutes: number): string {
	return new Date(utcMs + tzOffsetMinutes * 60_000).toISOString().slice(0, 10);
}

/**
 * The one definition of a day: a wearable's daily
 * value keeps its provider's date; anything else belongs to the person's local
 * day, in the time zone in effect at the reading, of when the reading started.
 */
export function observationDay(observation: MetricObservationV1): string {
	if (observation.dailyValue) return observation.dailyValue.providerDate;
	const { startUtcMs, tzOffsetMinutes } = observation.observedAt;
	return localDayOf(startUtcMs, tzOffsetMinutes);
}
