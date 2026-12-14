/**
 * Comparability groups and source priority.
 *
 * - Every observation belongs to one comparability group: its metric plus the
 *   method that measured it. One group shares a baseline. Different methods
 *   (camera against wearable heart rate, one wearable provider against
 *   another) are different groups and keep separate baselines. Combining
 *   groups needs a documented, validated adjustment, which this module does
 *   not offer.
 * - A score lists, per input metric, the methods it accepts in priority order.
 *   For each input it takes the first method that has values, and never mixes
 *   groups.
 * - App-reported values are excluded from every score unless the score lists
 *   them for that input, by app, with a weight below full weight. The engine
 *   builds every score's inputs through {@link selectScoreInputs}, so the rule
 *   holds in one place.
 */
import { isPlainObject } from "./json";
import type { Validation } from "./json";
import { SOURCE_KINDS } from "./observation";
import type { MetricObservationV1, ObservationSourceV1 } from "./observation";

/**
 * The method that measured a value: the source kind, with the provider for a
 * wearable (`wearable:oura`) and the app for an app report
 * (`app-reported:<App.id>`).
 */
export type SourceMethod = string;

export function sourceMethodOf(source: ObservationSourceV1): SourceMethod {
	if (source.kind === "wearable") return `wearable:${source.provider ?? ""}`;
	if (source.kind === "app-reported")
		return `app-reported:${source.appId ?? ""}`;
	return source.kind;
}

/** `metricId|method`. Observations in one group share a baseline. */
export function comparabilityGroupOf(observation: MetricObservationV1): string {
	return `${observation.metricId}|${sourceMethodOf(observation.source)}`;
}

/** One input of a score definition. */
export interface ScoreInputV1 {
	metricId: string;
	/**
	 * Methods in priority order, each exact: `camera`, `eeg`, `ppg`,
	 * `microphone`, `self-report` or `wearable:<provider>`. Never an app
	 * report; those go in `appReported`.
	 */
	sourcePriority: SourceMethod[];
	/** Listed only when this input may use app-reported values. */
	appReported?: {
		/** The apps whose reports count. */
		appIds: string[];
		/** The cap on their share of this input's weight, above 0 and below 1. */
		maxWeight: number;
	};
}

const METHOD_PATTERN =
	/^(camera|eeg|ppg|microphone|self-report|wearable:[a-z0-9_-]{1,64})$/;
const APP_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export function validateScoreInput(value: unknown): Validation<ScoreInputV1> {
	if (!isPlainObject(value)) return { ok: false, issues: ["not an object"] };
	const issues: string[] = [];
	if (typeof value.metricId !== "string" || value.metricId.length === 0)
		issues.push("metricId must be a non-empty string");
	const priority = value.sourcePriority;
	if (!Array.isArray(priority) || priority.length === 0) {
		issues.push("sourcePriority must list at least one method");
	} else {
		for (const m of priority)
			if (typeof m !== "string" || !METHOD_PATTERN.test(m))
				issues.push(`not a method a score may list: ${String(m)}`);
		if (new Set(priority).size !== priority.length)
			issues.push("sourcePriority repeats a method");
	}
	if (value.appReported !== undefined) {
		const a = value.appReported;
		if (!isPlainObject(a)) {
			issues.push("appReported must be an object");
		} else {
			if (
				!Array.isArray(a.appIds) ||
				a.appIds.length === 0 ||
				!a.appIds.every(
					(id) => typeof id === "string" && APP_ID_PATTERN.test(id),
				)
			)
				issues.push("appReported.appIds must list app ids");
			if (
				typeof a.maxWeight !== "number" ||
				!(a.maxWeight > 0 && a.maxWeight < 1)
			)
				issues.push("appReported.maxWeight must be above 0 and below 1");
		}
	}
	for (const key of Object.keys(value))
		if (!["metricId", "sourcePriority", "appReported"].includes(key))
			issues.push(`unknown field: ${key}`);
	return issues.length
		? { ok: false, issues }
		: { ok: true, value: value as unknown as ScoreInputV1 };
}

export interface SelectedScoreInput {
	/** The group the measured values come from, or null when none had values. */
	group: string | null;
	/** Values from that one group, withheld values left out. */
	observations: MetricObservationV1[];
	/** App reports this input lists, if any; their weight is capped at `maxWeight`. */
	appReported: MetricObservationV1[];
	maxAppReportedWeight: number;
}

/**
 * Picks one input's values: the first method in priority order that has a
 * value for the metric, plus app reports only when the input lists them.
 * Unknown-source (legacy) values are never selected; they need an upgrade
 * with a known source first.
 */
export function selectScoreInputs(
	observations: readonly MetricObservationV1[],
	input: ScoreInputV1,
): SelectedScoreInput {
	const usable = observations.filter(
		(o) => o.metricId === input.metricId && o.value !== null,
	);
	let group: string | null = null;
	let chosen: MetricObservationV1[] = [];
	for (const method of input.sourcePriority) {
		if (method.startsWith("app-reported")) continue;
		const matches = usable.filter(
			(o) =>
				o.source.kind !== "app-reported" &&
				o.source.kind !== "unknown" &&
				sourceMethodOf(o.source) === method,
		);
		if (matches.length > 0) {
			group = `${input.metricId}|${method}`;
			chosen = matches;
			break;
		}
	}
	const listed = input.appReported;
	const appReported = listed
		? usable.filter(
				(o) =>
					o.source.kind === "app-reported" &&
					listed.appIds.includes(o.source.appId ?? ""),
			)
		: [];
	return {
		group,
		observations: chosen,
		appReported,
		maxAppReportedWeight:
			listed && appReported.length > 0 ? listed.maxWeight : 0,
	};
}

/** Every source kind a score may list, for documentation and tooling. */
export const SCORE_SOURCE_KINDS = Object.freeze(
	SOURCE_KINDS.filter((k) => k !== "app-reported"),
);
