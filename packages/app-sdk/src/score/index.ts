// app-sdk/score: score definitions (the registry) and their computation over
// observations, on the person's device.
//
// Layer: score. May import: protocol, sessions, analytics.
//
// A score is weighted contributors. Each contributor is one metric, compared
// with the person's own baseline in one comparability group: today's value
// (the latest day within `freshDays`) against the median and spread of the
// daily values before it. A contributor with too little history is
// `building` and is left out; a score with too few contributors is withheld
// with a reason, never shown as a guess. App-reported values count only
// where the definition lists the app, capped below the contributor's full
// weight. Pure and deterministic: every device computes the same result from
// the same observations.
import {
	observationDay,
	selectScoreInputs,
	sourceMethodOf,
	validateScoreInput,
} from "../protocol/index";
import type {
	ExclusionReason,
	MetricObservationV1,
	ScoreInputV1,
	Validation,
} from "../protocol/index";

/**
 * How far the evidence behind a score goes. Only `advanced` and `validated`
 * are shown as consumer scores; `experimental` ones carry a beta label.
 */
export type EvidenceTier = "experimental" | "advanced" | "validated";

export interface ScoreContributorV1 {
	label: string;
	input: ScoreInputV1;
	/** Share of the score, above 0; a definition's weights sum to 1. */
	weight: number;
	/** Whether a value above the person's baseline raises the score. */
	direction: "higher" | "lower";
}

export interface ScoreDefinitionV1 {
	id: string;
	/** Raised whenever the computation or a contributor changes. */
	version: number;
	title: string;
	tier: EvidenceTier;
	contributors: ScoreContributorV1[];
	/** Contributors with measured (not app-reported) values needed to show the score. */
	minMeasuredContributors: number;
	/** Days of history a baseline is drawn from, before the current day. */
	baselineDays: number;
	/** Days with values a baseline needs. */
	minBaselineDays: number;
	/** How many days back "today's" value may come from (1 = today only). */
	freshDays: number;
}

export interface ContributionV1 {
	metricId: string;
	label: string;
	/** `used` counts; `building` has too little history; `missing` has no current value. */
	state: "used" | "building" | "missing";
	/** The measured group used, or null (app reports only, or nothing). */
	group: string | null;
	day: string | null;
	current: number | null;
	baselineMedian: number | null;
	/** Robust z: distance from the baseline in units of its spread, signed so above helps. */
	z: number | null;
	/** 0..100; 50 is the person's usual. */
	points: number | null;
	/** The weight it carried (reduced when only app reports were there). */
	weight: number;
	/** Share of this contribution from app reports, 0..cap. */
	appReportedShare: number;
}

export interface ScoreResultV1 {
	scoreId: string;
	version: number;
	algorithm: `${string}@${number}`;
	tier: EvidenceTier;
	/** The person's day the result is for. */
	day: string;
	state: "ready" | "withheld";
	/** 0..100 when ready. */
	value: number | null;
	reason?: ExclusionReason;
	contributors: ContributionV1[];
}

const DAY_MS = 86_400_000;
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`);
const shiftDay = (day: string, days: number) =>
	new Date(dayMs(day) + days * DAY_MS).toISOString().slice(0, 10);

function median(values: readonly number[]): number {
	const s = [...values].sort((a, b) => a - b);
	const mid = Math.floor(s.length / 2);
	return s.length % 2
		? (s[mid] as number)
		: ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

const logistic = (x: number) => 1 / (1 + Math.exp(-x));

/** Daily medians of one group's values, by the person's day. */
function dailyMedians(
	observations: readonly MetricObservationV1[],
): Map<string, number> {
	const byDay = new Map<string, number[]>();
	for (const o of observations) {
		if (o.value === null) continue;
		const day = observationDay(o);
		const list = byDay.get(day) ?? [];
		list.push(o.value);
		byDay.set(day, list);
	}
	return new Map([...byDay].map(([day, values]) => [day, median(values)]));
}

interface Assessed {
	state: "used" | "building" | "missing";
	day: string | null;
	current: number | null;
	baselineMedian: number | null;
	z: number | null;
	points: number | null;
}

/** Today's value of one group against its own baseline. */
function assess(
	observations: readonly MetricObservationV1[],
	definition: ScoreDefinitionV1,
	direction: "higher" | "lower",
	today: string,
): Assessed {
	const daily = dailyMedians(observations);
	const freshFrom = shiftDay(today, -(definition.freshDays - 1));
	const currentDay =
		[...daily.keys()]
			.filter((d) => d >= freshFrom && d <= today)
			.sort()
			.pop() ?? null;
	const none: Assessed = {
		state: "missing",
		day: null,
		current: null,
		baselineMedian: null,
		z: null,
		points: null,
	};
	if (currentDay === null) return none;
	const current = daily.get(currentDay) as number;
	const from = shiftDay(currentDay, -definition.baselineDays);
	const history = [...daily]
		.filter(([d]) => d >= from && d < currentDay)
		.map(([, v]) => v);
	if (history.length < definition.minBaselineDays)
		return { ...none, state: "building", day: currentDay, current };
	const m = median(history);
	const mad = median(history.map((v) => Math.abs(v - m)));
	// 1.4826 * MAD estimates the standard deviation; the floor keeps a very
	// steady history from turning small changes into extremes.
	const scale = Math.max(1.4826 * mad, Math.abs(m) * 0.02, 1e-6);
	const raw = (current - m) / scale;
	const z = Math.max(-3, Math.min(3, direction === "higher" ? raw : -raw));
	return {
		state: "used",
		day: currentDay,
		current,
		baselineMedian: m,
		z,
		points: 100 * logistic(z),
	};
}

/** Computes one score for the person's `today` (YYYY-MM-DD). */
export function computeScore(
	definition: ScoreDefinitionV1,
	observations: readonly MetricObservationV1[],
	today: string,
): ScoreResultV1 {
	const contributions: ContributionV1[] = definition.contributors.map((c) => {
		const selected = selectScoreInputs(observations, c.input);
		const measured = assess(
			selected.observations,
			definition,
			c.direction,
			today,
		);
		// App reports: each listed app is its own group with its own baseline.
		const byApp = new Map<string, MetricObservationV1[]>();
		for (const o of selected.appReported) {
			const key = sourceMethodOf(o.source);
			byApp.set(key, [...(byApp.get(key) ?? []), o]);
		}
		const appPoints = [...byApp.values()]
			.map((list) => assess(list, definition, c.direction, today))
			.filter((a) => a.state === "used")
			.map((a) => a.points as number);
		const app = appPoints.length
			? appPoints.reduce((s, p) => s + p, 0) / appPoints.length
			: null;
		const cap = selected.maxAppReportedWeight;
		const base = {
			metricId: c.input.metricId,
			label: c.label,
			group: selected.group,
			day: measured.day,
			current: measured.current,
			baselineMedian: measured.baselineMedian,
			z: measured.z,
		};
		if (measured.state === "used" && app !== null && cap > 0)
			return {
				...base,
				state: "used",
				points: (1 - cap) * (measured.points as number) + cap * app,
				weight: c.weight,
				appReportedShare: cap,
			};
		if (measured.state === "used")
			return {
				...base,
				state: "used",
				points: measured.points,
				weight: c.weight,
				appReportedShare: 0,
			};
		if (app !== null && cap > 0)
			return {
				...base,
				state: "used",
				points: app,
				weight: c.weight * cap,
				appReportedShare: 1,
			};
		return {
			...base,
			state: measured.state,
			points: null,
			weight: 0,
			appReportedShare: 0,
		};
	});

	const used = contributions.filter((c) => c.state === "used");
	const measuredCount = used.filter((c) => c.appReportedShare < 1).length;
	const result = {
		scoreId: definition.id,
		version: definition.version,
		algorithm: `${definition.id}@${definition.version}` as const,
		tier: definition.tier,
		day: today,
		contributors: contributions,
	};
	if (measuredCount < definition.minMeasuredContributors) {
		const building = contributions.some((c) => c.state === "building");
		return {
			...result,
			state: "withheld",
			value: null,
			reason: building ? "insufficient_baseline" : "inputs_missing",
		};
	}
	const total = used.reduce((s, c) => s + c.weight, 0);
	const value =
		used.reduce((s, c) => s + (c.points as number) * c.weight, 0) / total;
	return { ...result, state: "ready", value: Math.round(value) };
}

export function validateScoreDefinition(
	value: ScoreDefinitionV1,
): Validation<ScoreDefinitionV1> {
	const issues: string[] = [];
	if (!/^[a-z][a-z0-9_-]{0,63}$/.test(value.id)) issues.push("bad id");
	if (!Number.isInteger(value.version) || value.version < 1)
		issues.push("version must be a positive integer");
	if (value.contributors.length === 0) issues.push("no contributors");
	const metrics = new Set<string>();
	for (const c of value.contributors) {
		const input = validateScoreInput(c.input);
		if (!input.ok) issues.push(...input.issues.map((i) => `${c.label}: ${i}`));
		if (!(c.weight > 0)) issues.push(`${c.label}: weight must be above 0`);
		if (metrics.has(c.input.metricId))
			issues.push(`${c.input.metricId} appears twice`);
		metrics.add(c.input.metricId);
	}
	const sum = value.contributors.reduce((s, c) => s + c.weight, 0);
	if (Math.abs(sum - 1) > 1e-9) issues.push(`weights sum to ${sum}, not 1`);
	if (
		!Number.isInteger(value.minMeasuredContributors) ||
		value.minMeasuredContributors < 1 ||
		value.minMeasuredContributors > value.contributors.length
	)
		issues.push("minMeasuredContributors out of range");
	for (const key of ["baselineDays", "minBaselineDays", "freshDays"] as const)
		if (!Number.isInteger(value[key]) || value[key] < 1)
			issues.push(`${key} must be a positive integer`);
	if (value.minBaselineDays > value.baselineDays)
		issues.push("minBaselineDays exceeds baselineDays");
	return issues.length ? { ok: false, issues } : { ok: true, value };
}

/** Wearable providers whose daily summaries the score accepts, in priority order. */
export const WEARABLE_PRIORITY = Object.freeze([
	"wearable:oura",
	"wearable:whoop",
	"wearable:garmin",
	"wearable:polar",
	"wearable:fitbit",
	"wearable:withings",
	"wearable:apple",
	"wearable:samsung",
	"wearable:google",
	"wearable:suunto",
]);

export interface ElataScoreOptions {
	/**
	 * Apps whose `affect.calm` reports may contribute, by `App.id`, capped at
	 * `calmAppWeightCap` of that contributor. Empty leaves calm out.
	 */
	calmApps?: readonly string[];
	calmAppWeightCap?: number;
}

/**
 * The Elata Score, version 1 (experimental): how today compares with the
 * person's own last 30 days on heart-rate variability, resting heart rate and
 * sleep, plus calm reported by listed apps. Nothing about it leaves the device
 * and it never drives rewards.
 */
export function elataScoreDefinition(
	options: ElataScoreOptions = {},
): ScoreDefinitionV1 {
	const calmApps = [...(options.calmApps ?? [])];
	const heart = [...WEARABLE_PRIORITY, "ppg", "camera"];
	const contributors: ScoreContributorV1[] = [
		{
			label: "Heart-rate variability",
			input: { metricId: "cardio.hrv_rmssd", sourcePriority: heart },
			weight: 0.35,
			direction: "higher",
		},
		{
			label: "Resting heart rate",
			input: { metricId: "cardio.resting_heart_rate", sourcePriority: heart },
			weight: 0.25,
			direction: "lower",
		},
		{
			label: "Sleep",
			input: {
				metricId: "sleep.duration",
				sourcePriority: [...WEARABLE_PRIORITY],
			},
			weight: 0.2,
			direction: "higher",
		},
		{
			label: "Calm",
			input: {
				metricId: "affect.calm",
				sourcePriority: ["self-report"],
				...(calmApps.length
					? {
							appReported: {
								appIds: calmApps,
								maxWeight: options.calmAppWeightCap ?? 0.5,
							},
						}
					: {}),
			},
			weight: 0.2,
			direction: "higher",
		},
	];
	return {
		id: "elata-score",
		version: 1,
		title: "Elata Score",
		tier: "experimental",
		contributors,
		minMeasuredContributors: 2,
		baselineDays: 30,
		minBaselineDays: 7,
		freshDays: 2,
	};
}
