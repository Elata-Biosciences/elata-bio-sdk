/**
 * The app-facing API (connect, storage, reports, sync), the dev host,
 * the protocol client and the on-device score.
 */
import { connect } from "../index";
import { connectDev, createDevTarget, startDevHost } from "../dev/index";
import {
	MANIFEST_SCHEMA,
	OBSERVATION_SCHEMA,
	PROTOCOL_VERSIONS,
	PROVENANCE_SCHEMA,
	ProtocolError,
	createProtocolClient,
	validateManifest,
} from "../protocol/index";
import type {
	AppManifestV1,
	FrameTransport,
	MetricObservationV1,
} from "../protocol/index";
import {
	computeScore,
	elataScoreDefinition,
	validateScoreDefinition,
} from "../score/index";
import type { ScoreDefinitionV1 } from "../score/index";
import { localBackend } from "../storage/index";

const manifest: AppManifestV1 = {
	schema: MANIFEST_SCHEMA,
	protocol: { versions: [...PROTOCOL_VERSIONS] },
	scopes: ["records", "sync.request", "observations.report"],
	collections: [
		{ name: "notes", dataClass: 2, merge: "lww" },
		{ name: "best", dataClass: "public", merge: "lww" },
	],
	reports: [{ metricId: "affect.calm", unit: null }],
};

const calm = (id: string, value: number) => ({
	id,
	metricId: "affect.calm",
	value,
	startUtcMs: Date.UTC(2026, 10, 16, 9),
	tzOffsetMinutes: 0,
});

describe("manifest reports", () => {
	it("pairs the scope with the declarations and checks them", () => {
		expect(validateManifest(manifest).ok).toBe(true);
		const issues = (m: Partial<AppManifestV1>) => {
			const r = validateManifest({ ...manifest, ...m });
			return r.ok ? [] : r.issues;
		};
		expect(issues({ scopes: ["records"] })).toContain(
			"declaring reports needs the observations.report scope",
		);
		expect(issues({ reports: undefined })).toContain(
			"the observations.report scope needs reports to declare",
		);
		expect(issues({ reports: [{ metricId: "Calm", unit: null }] })).toEqual([
			"bad report metricId: Calm",
		]);
		expect(
			issues({
				reports: [
					{ metricId: "affect.calm", unit: null },
					{ metricId: "affect.calm", unit: "x" },
				],
			}),
		).toEqual(["repeated report metric: affect.calm"]);
	});
});

describe("the dev host and the app API", () => {
	it("stores records in declared collections, with the declared class", async () => {
		const app = await connectDev({ manifest });
		expect(app.mode).toBe("platform");
		const notes = app.storage.collection<{ text: string }>("notes");
		await notes.put("n1", { text: "first" });
		await notes.put("n2", { text: "second" });
		await notes.put("n1", { text: "edited" });
		expect(await notes.get("n1")).toEqual({ text: "edited" });
		expect((await notes.all()).map((r) => r.id)).toEqual(["n2", "n1"]);
		expect(app.target.records("dev-app").map((r) => r.dataClass)).toEqual([2, 2]);
		expect(await notes.delete("n2")).toBe(true);
		expect(await notes.delete("n2")).toBe(false);
		await notes.clear();
		expect(await notes.all()).toEqual([]);
		expect(() => app.storage.collection("undeclared")).toThrow(ProtocolError);
		await expect(
			app.storage.collection("best").put("b", { heartRate: 61 }),
		).rejects.toMatchObject({ code: "class_not_allowed" });
		app.close();
	});

	it("pages through long collections", async () => {
		const app = await connectDev({ manifest });
		const notes = app.storage.collection<number>("notes");
		for (let i = 0; i < 520; i++) await notes.put(`n${i}`, i);
		const all = await notes.all();
		expect(all).toHaveLength(520);
		expect(new Set(all.map((r) => r.id)).size).toBe(520);
		app.close();
	});

	it("files reports under the app, never a source the app picks", async () => {
		const app = await connectDev({ manifest, appId: "app_calm" });
		expect(app.can("observations.report")).toBe(true);
		expect(app.observations.declared).toEqual(manifest.reports);
		expect(await app.observations.report([calm("s1", 0.7)])).toEqual({ accepted: 1 });
		const [stored] = app.target.reportedObservations("app_calm");
		expect(stored).toMatchObject({
			observationId: "app:app_calm:s1",
			source: { kind: "app-reported", appId: "app_calm" },
			value: 0.7,
			measurementClass: "product-composite",
		});
		await expect(
			app.observations.report([{ ...calm("s2", 1), metricId: "game.score" }]),
		).rejects.toMatchObject({ code: "scope_denied" });
		await expect(
			app.observations.report([{ ...calm("s3", 1), appId: "other" } as never]),
		).rejects.toMatchObject({ code: "invalid_message" });
		app.close();
	});

	it("reports sync as the host does, and keeps two apps apart", async () => {
		const target = createDevTarget({ sync: { state: "off" } });
		const a = await connectDev({ manifest, appId: "a", target });
		const b = await connectDev({ manifest, appId: "b", target });
		expect(a.sync.current).toEqual({ state: "off" });
		expect(await a.sync.request()).toEqual({ state: "off" });
		await a.storage.collection("notes").put("x", "secret");
		expect(await b.storage.collection("notes").get("x")).toBeNull();
		a.close();
		b.close();
	});

	it("connects through the real handshake when framed", async () => {
		const listeners = new Set<(event: MessageEvent) => void>();
		const window = {
			addEventListener: (_: "message", fn: (event: MessageEvent) => void) => listeners.add(fn),
			removeEventListener: (_: "message", fn: (event: MessageEvent) => void) =>
				listeners.delete(fn),
			postMessage(message: unknown, _origin: string, transfer?: Transferable[]) {
				for (const fn of [...listeners])
					fn({ data: message, ports: transfer ?? [] } as unknown as MessageEvent);
			},
		};
		const pending = connect({ framed: true, target: window, timeoutMs: 1000 });
		const host = await startDevHost({ manifest, frame: window });
		const app = await pending;
		expect(app.mode).toBe("platform");
		await app.storage.collection("notes").put("k", 1);
		expect(host.target.records("dev-app")).toHaveLength(1);
		app.close();
		host.stop();
	});
});

describe("standalone", () => {
	it("keeps records in this browser and sends reports nowhere", async () => {
		const saved = new Map<string, string>();
		const store = {
			getItem: (k: string) => saved.get(k) ?? null,
			setItem: (k: string, v: string) => void saved.set(k, v),
		};
		const first = localBackend({ store });
		await first.put({ collection: "notes", id: "n", dataClass: 2, data: { a: 1 } });
		const second = localBackend({ store });
		expect((await second.get("notes", "n"))?.data).toEqual({ a: 1 });
		await expect(
			second.put({ collection: "best", id: "b", dataClass: "public", data: { hrv: 40 } }),
		).rejects.toMatchObject({ code: "class_not_allowed" });

		const app = await connect({ manifest, framed: false, standalone: "memory" });
		expect(app.mode).toBe("standalone");
		expect(app.sync.current).toEqual({ state: "unavailable" });
		expect(await app.observations.report([calm("s", 1)])).toEqual({ accepted: 0 });
		await app.storage.collection("notes").put("n", 1);
		expect(await app.storage.collection("notes").get("n")).toBe(1);
	});

	it("falls back when a framed app hears no host, unless told not to", async () => {
		const quiet = { addEventListener() {}, removeEventListener() {} };
		const app = await connect({ manifest, framed: true, target: quiet, timeoutMs: 20, standalone: "memory" });
		expect(app.mode).toBe("standalone");
		await expect(
			connect({ manifest, framed: true, target: quiet, timeoutMs: 20, standalone: false }),
		).rejects.toMatchObject({ code: "handshake_timeout" });
		await expect(connect({ framed: false, standalone: false })).rejects.toBeInstanceOf(
			ProtocolError,
		);
	});
});

describe("the protocol client", () => {
	const scripted = (answer: (frame: { id: string; op: string }) => unknown) => {
		let listener: ((frame: unknown) => void) | null = null;
		const transport: FrameTransport = {
			send: (frame) => {
				const reply = answer(frame as { id: string; op: string });
				if (reply !== undefined) queueMicrotask(() => listener?.(reply));
			},
			receive: (fn) => {
				listener = fn;
			},
			close: () => undefined,
		};
		return transport;
	};
	const hello = { v: 1, scopes: [], collections: [], sync: { state: "off" } };

	it("refuses a result that does not have its op's shape", async () => {
		const client = createProtocolClient(
			scripted((f) =>
				f.op === "hello"
					? { id: f.id, ok: true, result: hello }
					: { id: f.id, ok: true, result: { accepted: "all" } },
			),
		);
		await client.hello();
		await expect(
			client.request("observations.report", { observations: [calm("a", 1)] }),
		).rejects.toMatchObject({ code: "invalid_message" });
	});

	it("needs hello first, times out, and fails pending requests on close", async () => {
		const silent = createProtocolClient(scripted(() => undefined), { timeoutMs: 20 });
		await expect(silent.request("sync.status", {})).rejects.toMatchObject({ code: "not_ready" });
		await expect(silent.hello()).rejects.toMatchObject({ code: "timeout" });
		const closing = createProtocolClient(scripted(() => undefined), { timeoutMs: Number.POSITIVE_INFINITY });
		const waiting = closing.hello();
		closing.close();
		await expect(waiting).rejects.toMatchObject({ code: "disposed" });
	});
});

// --- score -----------------------------------------------------------------

function obs(
	metricId: string,
	day: string,
	value: number,
	source: MetricObservationV1["source"],
	n = 0,
): MetricObservationV1 {
	const start = Date.parse(`${day}T08:00:00Z`) + n;
	return {
		schema: OBSERVATION_SCHEMA,
		observationId: `${metricId}-${source.kind}-${source.provider ?? source.appId ?? ""}-${day}-${n}`,
		metricId,
		metricVersion: "1",
		source,
		observedAt: { startUtcMs: start, endUtcMs: start, tzOffsetMinutes: 0 },
		unit: null,
		value,
		quality: 1,
		coverage: 1,
		evidenceBasis: "direct-observable",
		measurementClass: "measured",
		provenance: {
			schema: PROVENANCE_SCHEMA,
			engine: "ts",
			algorithm: "test@1",
			configId: "t",
			packageVersion: "0",
			inputStreamIds: [],
			computedAtEpochMs: 0,
		},
	};
}

const oura = { kind: "wearable" as const, provider: "oura" };
const days = (n: number, end = "2026-11-16") =>
	Array.from({ length: n }, (_, i) =>
		new Date(Date.parse(`${end}T00:00:00Z`) - (n - 1 - i) * 86_400_000)
			.toISOString()
			.slice(0, 10),
	);
/** A month of steady history (alternating around `base`) and today's value. */
function series(
	metricId: string,
	base: number,
	today: number,
	source: MetricObservationV1["source"] = oura,
	spread = 2,
) {
	const history = days(16, "2026-11-15").map((d, i) =>
		obs(metricId, d, base + (i % 2 ? spread : -spread), source),
	);
	return [...history, obs(metricId, "2026-11-16", today, source)];
}

describe("the on-device score", () => {
	const definition = elataScoreDefinition();

	it("is a valid definition, and a broken one is refused", () => {
		expect(validateScoreDefinition(definition).ok).toBe(true);
		const broken: ScoreDefinitionV1 = {
			...definition,
			contributors: definition.contributors.map((c) => ({ ...c, weight: 0.5 })),
		};
		expect(validateScoreDefinition(broken).ok).toBe(false);
	});

	it("is 50 on a usual day, higher on a better one, lower on a worse one", () => {
		const usual = computeScore(
			definition,
			[...series("cardio.hrv_rmssd", 60, 60), ...series("cardio.resting_heart_rate", 55, 55)],
			"2026-11-16",
		);
		expect(usual).toMatchObject({ state: "ready", value: 50, algorithm: "elata-score@1" });
		const better = computeScore(
			definition,
			[...series("cardio.hrv_rmssd", 60, 66), ...series("cardio.resting_heart_rate", 55, 51)],
			"2026-11-16",
		);
		const worse = computeScore(
			definition,
			[...series("cardio.hrv_rmssd", 60, 54), ...series("cardio.resting_heart_rate", 55, 59)],
			"2026-11-16",
		);
		expect(better.value).toBeGreaterThan(70);
		expect(worse.value).toBeLessThan(30);
	});

	it("is withheld with its reason while baselines build or inputs are missing", () => {
		const short = [
			...days(4).map((d) => obs("cardio.hrv_rmssd", d, 60, oura)),
			...days(4).map((d) => obs("cardio.resting_heart_rate", d, 55, oura)),
		];
		expect(computeScore(definition, short, "2026-11-16")).toMatchObject({
			state: "withheld",
			value: null,
			reason: "insufficient_baseline",
		});
		expect(computeScore(definition, [], "2026-11-16")).toMatchObject({
			state: "withheld",
			reason: "inputs_missing",
		});
		const stale = series("cardio.hrv_rmssd", 60, 60).map((o) => ({ ...o }));
		expect(
			computeScore(definition, [...stale, ...series("cardio.resting_heart_rate", 55, 55)], "2026-11-20")
				.state,
		).toBe("withheld");
	});

	it("never mixes providers: the first in priority order with a value wins", () => {
		const garmin = { kind: "wearable" as const, provider: "garmin" };
		const result = computeScore(
			definition,
			[
				...series("cardio.hrv_rmssd", 60, 60),
				...series("cardio.hrv_rmssd", 30, 90, garmin),
				...series("cardio.resting_heart_rate", 55, 55),
			],
			"2026-11-16",
		);
		expect(result.contributors[0]).toMatchObject({ group: "cardio.hrv_rmssd|wearable:oura", points: 50 });
	});

	it("leaves app reports out unless the app is listed, and caps them when it is", () => {
		const fromApp = (appId: string) =>
			series("affect.calm", 0.5, 0.9, { kind: "app-reported", appId }, 0.05);
		const measured = [
			...series("cardio.hrv_rmssd", 60, 60),
			...series("cardio.resting_heart_rate", 55, 55),
		];
		const unlisted = computeScore(definition, [...measured, ...fromApp("app_a")], "2026-11-16");
		expect(unlisted.value).toBe(50);
		const listed = elataScoreDefinition({ calmApps: ["app_a"], calmAppWeightCap: 0.5 });
		const withCalm = computeScore(listed, [...measured, ...fromApp("app_a")], "2026-11-16");
		const calmPart = withCalm.contributors.find((c) => c.metricId === "affect.calm");
		expect(calmPart).toMatchObject({ state: "used", appReportedShare: 1, weight: 0.1 });
		expect(withCalm.value).toBeGreaterThan(50);
		// App reports never stand in for a measured contributor: one measured
		// input plus calm is still one short of the two the score needs.
		const oneMeasured = [...series("cardio.hrv_rmssd", 60, 60), ...fromApp("app_a")];
		expect(computeScore(listed, oneMeasured, "2026-11-16")).toMatchObject({
			state: "withheld",
			reason: "inputs_missing",
		});
	});

	it("gives the same result whatever order the observations come in", () => {
		const input = [
			...series("cardio.hrv_rmssd", 60, 64),
			...series("cardio.resting_heart_rate", 55, 53),
			...series("sleep.duration", 420, 400),
		];
		const a = computeScore(definition, input, "2026-11-16");
		const b = computeScore(definition, [...input].reverse(), "2026-11-16");
		expect(b).toEqual(a);
	});
});
