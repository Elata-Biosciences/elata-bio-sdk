import type { MessageBody } from "./sender";

/**
 * What the rPPG engine produces for one analysis window, in the terms the
 * port uses. The host builds it from the engine's own output (see
 * {@link engineWindowFromMetrics}), never from a display reading: a reading
 * is the number on screen, with the detail already lost.
 */
export interface EngineWindowOutput {
	/** Heart rate in beats per minute, or null while there is none. */
	bpm: number | null;
	/** RMSSD in milliseconds, or null until the window is long enough. */
	rmssdMs: number | null;
	/** Breaths per minute, or null when not estimated. */
	respirationRate?: number | null;
	/** 0..1 signal quality. */
	quality: number;
	/** 0..1 confidence in the rate. */
	confidence: number;
	/** True until the engine has a first rate. */
	warmingUp: boolean;
	/** The engine's reading tier (0 to 5) when it has one. */
	tier?: number | null;
	/**
	 * Inter-beat intervals in milliseconds that are new since the previous
	 * window, oldest first. Pass each interval once: the adapter keeps no state
	 * and sends what it is given.
	 */
	ibisMs?: readonly number[];
}

/** The fields of the engine's `Metrics` that this adapter reads. */
export interface EngineMetricsLike {
	reading?: { bpm: number; tier: number } | null;
	bpm?: number | null;
	confidence?: number;
	signal_quality?: number;
	hrv_rmssd?: number | null;
	respiration_rate?: number | null;
}

/** Shortest and longest inter-beat interval a heart can have (240 and 24 bpm). */
export const MIN_IBI_MS = 250;
export const MAX_IBI_MS = 2500;
/** Most `beat` messages one window may produce. */
export const MAX_BEATS_PER_WINDOW = 32;

const unit = (v: unknown): number =>
	typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
const positiveOrNull = (v: unknown): number | null =>
	typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
const nonNegativeOrNull = (v: unknown): number | null =>
	typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;

/**
 * Read the engine's `Metrics` as one window. The rate is the pulse-checked
 * reading when there is one, else `bpm`. `ibisMs` is passed through: `Metrics`
 * carries no beat intervals, so the host takes them from the engine's beat
 * detector and hands over only the new ones.
 */
export function engineWindowFromMetrics(
	metrics: EngineMetricsLike,
	ibisMs?: readonly number[],
): EngineWindowOutput {
	const bpm = positiveOrNull(metrics.reading?.bpm ?? metrics.bpm);
	const out: EngineWindowOutput = {
		bpm,
		rmssdMs: nonNegativeOrNull(metrics.hrv_rmssd),
		respirationRate: positiveOrNull(metrics.respiration_rate),
		quality: unit(metrics.signal_quality),
		confidence: unit(metrics.confidence),
		warmingUp: bpm === null,
		tier: metrics.reading?.tier ?? null,
	};
	if (ibisMs) out.ibisMs = ibisMs;
	return out;
}

/**
 * The port messages for one engine window: one `live`, then one `beat` for
 * each new inter-beat interval that a heart can have. Heart rate and HRV go
 * out as `live` and `beat`, never as `metric`. `seq` and `tMs` are stamped when
 * the host sends (see `createPortSender`).
 *
 * `readingTier` is the engine's tier as a decimal string (`"0"` to `"5"`) and
 * `"none"` without one: a provisional vocabulary until the design names it.
 */
export function messagesFromEngineWindow(
	window: EngineWindowOutput,
): MessageBody[] {
	const quality = unit(window.quality);
	const confidence = unit(window.confidence);
	const messages: MessageBody[] = [
		{
			type: "live",
			heartRate: positiveOrNull(window.bpm),
			hrvRmssd: nonNegativeOrNull(window.rmssdMs),
			respirationRate: positiveOrNull(window.respirationRate),
			quality,
			confidence,
			warmingUp: window.warmingUp === true,
			readingTier:
				typeof window.tier === "number" && Number.isInteger(window.tier)
					? String(window.tier)
					: "none",
		},
	];
	let beats = 0;
	for (const ibi of window.ibisMs ?? []) {
		if (beats >= MAX_BEATS_PER_WINDOW) break;
		if (!Number.isFinite(ibi) || ibi < MIN_IBI_MS || ibi > MAX_IBI_MS) continue;
		messages.push({ type: "beat", ibiMs: Math.round(ibi), confidence });
		beats += 1;
	}
	return messages;
}
