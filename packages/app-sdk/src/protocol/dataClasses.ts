/**
 * Storage classes. The class alone decides where data
 * may go, and the host enforces it; an app only declares which class its data
 * belongs to.
 *
 * - Class 0, raw signal (camera, EEG, PPG, microphone audio): device only,
 *   never synced or sent.
 * - Class 1, personal health data (observations, metrics, scores,
 *   self-reports, the person's own words): device, plus encrypted sync if on.
 *   Leaves only as an approved summary to an app, or to a model provider under
 *   a named consent.
 * - Class 2, app data (settings, saves, records without health values):
 *   device, plus encrypted sync if on.
 * - Public app data (leaderboards, multiplayer state): plaintext on the
 *   server, disclosed when the app is approved. Never health measurements or
 *   anything derived from them; the host rejects observations and
 *   metric-shaped data in this class (see {@link publicDataIssues}).
 *
 * Egress to a model provider or a research use is a named consent purpose, not
 * a class. Protocol v1 first shipped classes 0 to 4; classes 3 (platform
 * aggregate) and 4 (external) are gone, and no stored record ever used them.
 */
import { OBSERVATION_SCHEMA } from "./observation";

export const PUBLIC_DATA_CLASS = "public" as const;

export const DATA_CLASSES = Object.freeze({
	/** Camera, EEG, PPG and microphone signal. Device only. */
	RAW_SIGNAL: 0,
	/** Observations, metrics, scores, self-reports, the person's words. Device; encrypted sync. */
	PERSONAL_HEALTH: 1,
	/** Settings, saves, records without health values. Device; encrypted sync. */
	APP_DATA: 2,
	/** Leaderboards, multiplayer state. Plaintext on the server; never health data. */
	PUBLIC: PUBLIC_DATA_CLASS,
} as const);

export type DataClass = 0 | 1 | 2 | typeof PUBLIC_DATA_CLASS;

export interface DataClassInfo {
	name: string;
	/** Where the data may live. */
	home: "device" | "device+encrypted-sync" | "server-plaintext";
	/** What may leave, and through which gate. */
	egress: string;
}

export const DATA_CLASS_INFO: Readonly<Record<DataClass, DataClassInfo>> =
	Object.freeze({
		0: {
			name: "raw signal",
			home: "device",
			egress: "never synced or sent; export needs a user action",
		},
		1: {
			name: "personal health data",
			home: "device+encrypted-sync",
			egress:
				"encrypted sync if on; an approved summary to an app, or a model provider under named consent",
		},
		2: {
			name: "app data",
			home: "device+encrypted-sync",
			egress: "encrypted sync if on",
		},
		public: {
			name: "public app data",
			home: "server-plaintext",
			egress: "plaintext on the server, disclosed at app approval",
		},
	});

/** Raw-signal modalities. Each is class 0 wherever it is recorded. */
export const RAW_SIGNAL_MODALITIES = Object.freeze([
	"camera",
	"eeg",
	"ppg",
	"microphone",
] as const);
export type RawSignalModality = (typeof RAW_SIGNAL_MODALITIES)[number];

/** The class of a raw-signal modality: always 0. */
export function dataClassOfModality(_modality: RawSignalModality): 0 {
	return 0;
}

/**
 * Classes an app may store as records. Raw signal travels only through
 * sessions; nothing an app writes is a consent purpose.
 */
export const RECORD_DATA_CLASSES = Object.freeze([
	1,
	2,
	PUBLIC_DATA_CLASS,
] as const);
export type RecordDataClass = (typeof RECORD_DATA_CLASSES)[number];

export function isDataClass(value: unknown): value is DataClass {
	return (
		value === 0 || value === 1 || value === 2 || value === PUBLIC_DATA_CLASS
	);
}

export function isRecordDataClass(value: unknown): value is RecordDataClass {
	return value === 1 || value === 2 || value === PUBLIC_DATA_CLASS;
}

/**
 * Key names that mark health data. Compared after lowercasing and removing
 * `_`, `-` and spaces, so `heart_rate`, `heartRate` and `Heart-Rate` all match.
 * Only unambiguous names: `alpha`, `delta`, `focus` or `steps` are common in
 * game state and would refuse honest data, so they are left to app review.
 */
const HEALTH_KEYS = new Set([
	"heartrate",
	"restingheartrate",
	"hr",
	"bpm",
	"pulse",
	"pulserate",
	"hrv",
	"rmssd",
	"sdnn",
	"pnn50",
	"rrinterval",
	"rrintervals",
	"respiration",
	"respirationrate",
	"respiratoryrate",
	"breathingrate",
	"spo2",
	"oxygensaturation",
	"bloodpressure",
	"systolic",
	"diastolic",
	"bodytemperature",
	"skintemperature",
	"eeg",
	"bandpower",
	"bandpowers",
	"alphapower",
	"betapower",
	"thetapower",
	"deltapower",
	"gammapower",
	"stress",
	"stresslevel",
	"mood",
	"affect",
	"valence",
	"arousal",
	"emotion",
	"readiness",
	"vitality",
	"sleepscore",
	"elatascore",
	"metricid",
	"observationid",
	"evidencebasis",
	"measurementclass",
]);

/** Any version of the observation schema, not only the current one. */
const OBSERVATION_SCHEMA_FAMILY = `${OBSERVATION_SCHEMA.split("/")[0]}/`;

const normalizeKey = (key: string): string =>
	key.toLowerCase().replace(/[\s_-]/g, "");

const MAX_SCAN_DEPTH = 32;

/**
 * Why `data` may not be stored in the public class, or an empty list when it
 * may. Rejects observations (by schema) and metric-shaped data (any object key
 * that names a health quantity, at any depth).
 *
 * This is a backstop, not the control: a biofeedback game score derived from
 * heart rate can be stored under an innocent key. The control is the manifest
 * declaration plus app review, and the disclosure says so.
 */
export function publicDataIssues(data: unknown): string[] {
	const issues: string[] = [];
	const visit = (value: unknown, path: string, depth: number): void => {
		if (depth > MAX_SCAN_DEPTH || value === null || typeof value !== "object")
			return;
		if (Array.isArray(value)) {
			value.forEach((v, i) => visit(v, `${path}[${i}]`, depth + 1));
			return;
		}
		const obj = value as Record<string, unknown>;
		if (
			typeof obj.schema === "string" &&
			obj.schema.startsWith(OBSERVATION_SCHEMA_FAMILY)
		)
			issues.push(`${path || "data"} is a metric observation`);
		for (const [key, v] of Object.entries(obj)) {
			const at = path ? `${path}.${key}` : key;
			if (HEALTH_KEYS.has(normalizeKey(key)))
				issues.push(`${at} names a health value`);
			visit(v, at, depth + 1);
		}
	};
	visit(data, "", 0);
	return issues;
}
