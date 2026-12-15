// Mock host for ContactlessKit: serve every grant group from the app-sdk dev
// host with synthetic values, so an app can be built and tested without a
// camera or a microphone. Nothing here touches a sensor.
//
//   import { connectDev } from "@elata-biosciences/app-sdk/dev";
//   import { mockContactless } from "@elata-biosciences/contactlesskit/mock";
//
//   const mock = mockContactless();
//   const app = await connectDev({
//     manifest,
//     enableReserved: ["camera.read", "microphone.read"],
//     devices: mock.devices,
//   });
//
// The values are made up. They move inside each metric's range so an app's
// layout and handlers can be exercised; they mean nothing about a person.
import type {
	DevDeviceSession,
	DevDevicesOptions,
} from "@elata-biosciences/app-sdk/dev";
import type { CatalogFeature, CatalogMetric } from "../catalog";
import type { MetricValue } from "../core/wire";
import { createPortSender, type PortSender } from "../host/sender";
import {
	type ContactlessFeatureKind,
	type ContactlessGroup,
	type ContactlessMetricId,
	contactlessGroups,
	metricIdsOf,
	metricInfo,
} from "../metrics";
import {
	CONTACTLESS_FEATURE_TABLE,
	CONTACTLESS_METRIC_TABLE,
} from "../generated-metrics";
import type { PortCapability } from "../protocol";

export interface MockContactlessOptions {
	/**
	 * Serve only the metrics production serves to apps today. Default false:
	 * every metric in the kit, so an app can be built against all of them.
	 */
	productionOnly?: boolean;
	/** Milliseconds between two windows of values. Default 1000. */
	intervalMs?: number;
	/** Length of each window in milliseconds. Default 5000. */
	windowMs?: number;
	/**
	 * Send windows on a timer. Default true. Set false in tests and call
	 * `tick()` to send one window at a time.
	 */
	autoplay?: boolean;
	/** Fixed values for some metrics, as a function of the port's time in ms. */
	values?: Partial<Record<ContactlessMetricId, (tMs: number) => MetricValue>>;
	/** The port's clock; default `performance.now`, or `Date.now` without it. */
	clock?: () => number;
	/** Called once a port is open, after the mock starts driving it. */
	onOpen?(session: DevDeviceSession): void;
}

export interface MockContactless {
	/** Pass as `devices` to `connectDev` or `startDevHost` from app-sdk's dev entry. */
	readonly devices: DevDevicesOptions;
	/** The catalog the mock serves with `catalog.list`. */
	readonly catalog: { metrics: CatalogMetric[]; features: CatalogFeature[] };
	/** Send one window of values on every open port now. */
	tick(): void;
	/** The ports the mock is driving. */
	sessions(): readonly DevDeviceSession[];
	/** Stop every timer and close every port. */
	stop(): void;
}

const EVIDENCE = { status: "experimental", claimLevel: "no-claim" } as const;

const METRIC_IDS = Object.keys(
	CONTACTLESS_METRIC_TABLE,
) as ContactlessMetricId[];
const FEATURE_KINDS = Object.keys(
	CONTACTLESS_FEATURE_TABLE,
) as ContactlessFeatureKind[];

/** The catalog the mock host serves: the kit's tables, in the host's wire shape. */
export function mockCatalog(
	options: Pick<MockContactlessOptions, "productionOnly"> = {},
): { metrics: CatalogMetric[]; features: CatalogFeature[] } {
	const keep = (served: boolean) => !options.productionOnly || served;
	const metrics: CatalogMetric[] = [];
	for (const id of METRIC_IDS) {
		const info = metricInfo(id);
		if (!keep(info.servedByDefault)) continue;
		const entry: CatalogMetric = {
			id,
			version: info.version,
			capability: info.capability,
			unit: info.unit,
			group: info.group,
			status: EVIDENCE.status,
			claimLevel: EVIDENCE.claimLevel,
		};
		if (info.labels) entry.labels = [...info.labels];
		metrics.push(entry);
	}
	const features: CatalogFeature[] = [];
	for (const kind of FEATURE_KINDS) {
		const f = CONTACTLESS_FEATURE_TABLE[kind];
		if (!keep(f.servedByDefault)) continue;
		features.push({
			kind,
			kindVersion: f.kindVersion,
			capability: f.capability,
			group: f.group,
			shape: [...f.shape],
		});
	}
	return { metrics, features };
}

/**
 * The manifest `sensors` entries for some grant groups, one per sensor, for
 * a dev manifest. Give the groups the app uses; default every group.
 */
export function mockSensors(
	groups: readonly ContactlessGroup[] = contactlessGroups(),
	purpose = "Try the app with made-up values.",
): {
	capability: PortCapability;
	groups: ContactlessGroup[];
	purpose: string;
}[] {
	const by = new Map<PortCapability, ContactlessGroup[]>();
	for (const g of groups) {
		const cap = metricInfo(metricIdsOf(g)[0]).capability;
		by.set(cap, [...(by.get(cap) ?? []), g]);
	}
	return [...by].map(([capability, list]) => ({
		capability,
		groups: list,
		purpose,
	}));
}

function hash(text: string): number {
	let h = 2166136261;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

/** Where a metric's made-up values move when the lab defines no range. */
function spanFor(unit: string | null): readonly [number, number] {
	switch (unit) {
		case "bpm":
			return [58, 82];
		case "ms":
			return [40, 900];
		case "1/min":
			return [10, 18];
		case "dB":
		case "dBFS":
			return [-40, -10];
		case "Hz":
			return [0.8, 2.5];
		case "deg":
			return [-15, 15];
		case "count":
			return [0, 5];
		case "%":
			return [0.5, 5];
		default:
			return [0, 1];
	}
}

/**
 * A made-up value for a metric at a time: a slow wave inside the metric's
 * range, the same for the same id and time. Codes and counts are integers.
 */
export function mockValue(id: ContactlessMetricId, tMs: number): number {
	const info = metricInfo(id);
	const h = hash(id);
	const phase = ((h % 1000) / 1000) * 2 * Math.PI;
	const period = 20_000 + (h % 40_000);
	const wave = 0.5 + 0.4 * Math.sin((2 * Math.PI * tMs) / period + phase);
	if (info.unit === "code") {
		const n = info.labels?.length ?? (info.range ? info.range[1] : 1);
		const lo = info.range ? info.range[0] : 1;
		return Math.min(lo + Math.floor(wave * n), lo + n - 1);
	}
	const [lo, hi] = info.range ?? spanFor(info.unit);
	const v = lo + (hi - lo) * wave;
	return info.unit === "count" ? Math.round(v) : Number(v.toFixed(4));
}

interface Driven {
	session: DevDeviceSession;
	sender: PortSender;
	metrics: ContactlessMetricId[];
	vitals: boolean;
	/** The clock reading when the port opened: `tMs` 0. */
	start: number;
	timer?: ReturnType<typeof setInterval>;
}

/**
 * A mock host for every grant group. Pass `mock.devices` to app-sdk's dev
 * host: it serves the kit's catalog with `catalog.list`, grants what the
 * manifest declares, and on each open port sends one `metric` message per
 * granted metric every `intervalMs`, plus `live` and `beat` when the app was
 * granted `camera.heart`.
 */
export function mockContactless(
	options: MockContactlessOptions = {},
): MockContactless {
	const intervalMs = options.intervalMs ?? 1000;
	const windowMs = options.windowMs ?? 5000;
	const clock =
		options.clock ??
		(typeof performance !== "undefined"
			? () => performance.now()
			: () => Date.now());
	const catalog = mockCatalog(options);
	const driven = new Set<Driven>();

	const send = (d: Driven) => {
		const tMs = Math.max(0, Math.round(clock() - d.start));
		for (const id of d.metrics) {
			const info = metricInfo(id);
			const custom = options.values?.[id];
			const value = custom ? custom(tMs) : mockValue(id, tMs);
			d.sender.send({
				type: "metric",
				metricId: id,
				metricVersion: info.version,
				windowMs,
				value,
				quality: 0.9,
				coverage: 1,
				confidence: 0.8,
				evidence: { ...EVIDENCE },
			});
		}
		if (d.vitals) {
			const hr = 60 + 10 * Math.sin((2 * Math.PI * tMs) / 30_000);
			d.sender.send({
				type: "live",
				heartRate: Number(hr.toFixed(1)),
				hrvRmssd: 42,
				respirationRate: 14,
				quality: 0.9,
				confidence: 0.8,
				warmingUp: false,
				readingTier: "mock",
			});
			d.sender.send({
				type: "beat",
				ibiMs: Math.round(60_000 / hr),
				confidence: 0.8,
			});
		}
	};
	const stopOne = (d: Driven) => {
		if (d.timer !== undefined) clearInterval(d.timer);
		driven.delete(d);
	};

	const devices: DevDevicesOptions = {
		catalog,
		onOpen(session) {
			const capability = session.capability as PortCapability;
			const metrics = session.metrics.filter(
				(id): id is ContactlessMetricId =>
					metricInfo(id)?.capability === capability,
			);
			const start = clock();
			const d: Driven = {
				session,
				sender: createPortSender({
					sink: session.port,
					capability,
					clock,
				}),
				metrics,
				vitals:
					capability === "camera" && session.groups.includes("camera.heart"),
				start,
			};
			driven.add(d);
			// The app closing its port, or the host revoking it, ends the stream.
			session.port.addEventListener?.("close", () => stopOne(d));
			if (options.autoplay !== false && intervalMs > 0) {
				d.timer = setInterval(() => {
					try {
						send(d);
					} catch {
						stopOne(d);
					}
				}, intervalMs);
			}
			options.onOpen?.(session);
		},
	};

	return {
		devices,
		catalog,
		tick() {
			for (const d of [...driven]) send(d);
		},
		sessions: () => [...driven].map((d) => d.session),
		stop() {
			for (const d of [...driven]) {
				stopOne(d);
				d.session.close();
			}
		},
	};
}
