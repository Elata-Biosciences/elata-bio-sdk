/**
 * The protocol conformance suite. The host broker in the Elata platform repo
 * runs it against itself in CI, and this package runs it against its own
 * reference host, so both sides are held to one executable contract.
 *
 * Framework-free: each case is an async function that throws on failure, so
 * any test runner can call `runProtocolConformance` or wrap the cases.
 *
 *   const report = await runProtocolConformance({
 *     connect: ({ manifest, appId }) => wireUpMyBroker(manifest, appId),
 *   });
 *   expect(report.failed).toEqual([]);
 */
import { OBSERVATION_SCHEMA, PROVENANCE_SCHEMA } from "./observation";
import type { MetricObservationV1 } from "./observation";
import type { RecordDataClass } from "./dataClasses";
import type { ProtocolErrorCode } from "./errors";
import type { JsonValue } from "./json";
import { MANIFEST_SCHEMA } from "./manifest";
import type { AppManifestV1 } from "./manifest";
import { parseHostMessage, validateOpResult } from "./messages";
import type { ClientOp, HostResponse, OpResults } from "./messages";
import { PROTOCOL_LIMITS } from "./records";
import type { RecordV1 } from "./records";
import { PROTOCOL_VERSIONS, negotiateProtocolVersion } from "./version";

/** One app's connection to the host under test, like the app end of the port. */
export interface ConformanceTransport {
	send(frame: unknown): void;
	/** The listener gets the ports that came with a frame (`devices.opened`) as a second argument. */
	receive(
		listener: (frame: unknown, ports?: readonly MessagePort[]) => void,
	): void;
	close(): void;
}

export interface ConformanceTarget {
	/**
	 * Open a connection for one app. The host must treat `manifest` as that
	 * app's registered manifest, and keep each `appId`'s records apart.
	 * Records may persist across connections; every case uses a fresh appId.
	 */
	connect(app: {
		manifest: AppManifestV1;
		appId: string;
	}): ConformanceTransport | Promise<ConformanceTransport>;
	/**
	 * Identity the host holds for the person while the suite runs (wallet
	 * addresses, account ids, emails). The suite checks none of it, nor
	 * anything shaped like a wallet address, ever reaches the app.
	 */
	identityValues?: readonly string[];
	/**
	 * The observations the host stored from one app's reports. Optional; when
	 * given, the suite checks each is labeled app-reported under that app.
	 */
	reportedObservations?(
		appId: string,
	): readonly MetricObservationV1[] | Promise<readonly MetricObservationV1[]>;
}

export interface ConformanceCase {
	id: string;
	title: string;
	run(ctx: CaseContext): Promise<void>;
}

export interface ConformanceOptions {
	/** Per-response wait. Default 2000 ms. */
	timeoutMs?: number;
	/** Run only these case ids. */
	only?: readonly string[];
}

export interface ConformanceReport {
	passed: string[];
	failed: { id: string; error: string }[];
}

export class ConformanceFailure extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ConformanceFailure";
	}
}

/** The manifest cases use unless they need another. */
export const CONFORMANCE_MANIFEST: AppManifestV1 = Object.freeze({
	schema: MANIFEST_SCHEMA,
	protocol: { versions: [...PROTOCOL_VERSIONS] },
	scopes: ["records", "sync.request"],
	collections: [
		{ name: "journal", dataClass: 1, merge: "lww" },
		{ name: "settings", dataClass: 2, merge: "lww" },
		{ name: "events", dataClass: 2, merge: "append" },
		{ name: "leaderboard", dataClass: "public", merge: "lww" },
	],
}) as AppManifestV1;

function fail(message: string): never {
	throw new ConformanceFailure(message);
}

function same(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

export class ConformanceConnection {
	private v: number | null = null;
	private n = 0;
	private waiting: ((frame: unknown) => void) | null = null;
	private early: unknown[] = [];
	/** Every frame the host sent on this connection, events included. */
	readonly received: unknown[] = [];

	constructor(
		private readonly transport: ConformanceTransport,
		private readonly timeoutMs: number,
	) {
		transport.receive((frame) => {
			this.received.push(frame);
			const parsed = parseHostMessage(frame);
			if (parsed.ok && "event" in parsed.value) return;
			if (this.waiting) this.waiting(frame);
			else this.early.push(frame);
		});
	}

	send(frame: unknown): void {
		this.transport.send(frame);
	}

	/** Send a frame with an id and return the next response, checking its id. */
	async raw(
		frame: Record<string, unknown> & { id: string },
	): Promise<HostResponse> {
		if (this.early.length)
			fail(`host sent an unrequested frame: ${JSON.stringify(this.early[0])}`);
		const reply = new Promise<unknown>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.waiting = null;
				reject(
					new ConformanceFailure(
						`no response to ${String(frame.op)} within ${this.timeoutMs} ms`,
					),
				);
			}, this.timeoutMs);
			this.waiting = (f) => {
				clearTimeout(timer);
				this.waiting = null;
				resolve(f);
			};
		});
		this.transport.send(frame);
		const response = await reply;
		const parsed = parseHostMessage(response);
		if (!parsed.ok || "event" in parsed.value)
			fail(`malformed response: ${JSON.stringify(response)}`);
		const value = parsed.value as HostResponse;
		if (value.id !== frame.id)
			fail(
				`response id ${JSON.stringify(value.id)} does not echo request id ${frame.id}`,
			);
		return value;
	}

	nextId(): string {
		this.n += 1;
		return `c${this.n}`;
	}

	async hello(
		versions: number[] = [...PROTOCOL_VERSIONS],
	): Promise<OpResults["hello"]> {
		const result = await this.ok("hello", { versions });
		this.v = result.v;
		return result;
	}

	request(
		op: string,
		params: Record<string, unknown>,
		v?: number,
	): Promise<HostResponse> {
		const id = this.nextId();
		const frame: Record<string, unknown> & { id: string } =
			op === "hello"
				? { id, op, params }
				: { v: v ?? this.v ?? 1, id, op, params };
		return this.raw(frame);
	}

	async ok<Op extends ClientOp>(
		op: Op,
		params: Record<string, unknown>,
	): Promise<OpResults[Op]> {
		const response = await this.request(op, params);
		if (!response.ok)
			fail(
				`${op} failed with ${response.error.code}${response.error.message ? `: ${response.error.message}` : ""}`,
			);
		const checked = validateOpResult(op, response.result);
		if (!checked.ok)
			fail(
				`${op} returned a malformed result (${checked.issues.join("; ")}): ${JSON.stringify(response.result)}`,
			);
		return checked.value;
	}

	async error(
		op: string,
		params: Record<string, unknown>,
		code: ProtocolErrorCode,
		v?: number,
	): Promise<void> {
		const response = await this.request(op, params, v);
		if (response.ok) fail(`${op} succeeded; expected ${code}`);
		if (response.error.code !== code)
			fail(`${op} failed with ${response.error.code}; expected ${code}`);
	}

	close(): void {
		this.transport.close();
	}
}

export interface CaseContext {
	/** Open a connection as a fresh app (or as `appId`, to share an app between connections). */
	open(options?: {
		manifest?: AppManifestV1;
		appId?: string;
	}): Promise<ConformanceConnection>;
	/** A fresh app id for this case. */
	newAppId(): string;
	/** The target's `identityValues`. */
	identityValues: readonly string[];
	/** The target's stored reports for one app, when it exposes them. */
	reportedObservations?: (
		appId: string,
	) => Promise<readonly MetricObservationV1[]>;
}

/** A manifest that may report two metrics. */
export const REPORTS_MANIFEST: AppManifestV1 = Object.freeze({
	...CONFORMANCE_MANIFEST,
	scopes: ["records", "sync.request", "observations.report"],
	reports: [
		{ metricId: "affect.calm", unit: null },
		{ metricId: "game.reaction_time", unit: "ms" },
	],
}) as AppManifestV1;

/** One value as an app reports it. */
const report = (id: string, metricId = "affect.calm", value = 0.6) => ({
	id,
	metricId,
	value,
	startUtcMs: 1_700_000_000_000,
	endUtcMs: 1_700_000_060_000,
	tzOffsetMinutes: 60,
	quality: 0.9,
});

const DEFAULT_CLASS: Readonly<Record<string, RecordDataClass>> = {
	journal: 1,
	leaderboard: "public",
};

const put = (
	collection: string,
	id: string,
	data: JsonValue,
	dataClass: RecordDataClass = DEFAULT_CLASS[collection] ?? 2,
) => ({ record: { collection, id, dataClass, data } });

/** A complete observation, as an app might try to publish one. */
const SAMPLE_OBSERVATION = {
	schema: OBSERVATION_SCHEMA,
	observationId: "o1",
	metricId: "cardio.heart_rate",
	metricVersion: "1.0.0",
	value: 62,
	unit: "bpm",
	quality: 0.9,
	coverage: 1,
	evidenceBasis: "direct-observable",
	measurementClass: "measured",
	source: { kind: "camera" },
	observedAt: {
		startUtcMs: 1_700_000_000_000,
		endUtcMs: 1_700_000_030_000,
		tzOffsetMinutes: 0,
	},
	provenance: {
		schema: PROVENANCE_SCHEMA,
		engine: "ts",
		algorithm: "rppg_pos@1",
		configId: "default",
		packageVersion: "0.0.0",
		inputStreamIds: ["s1"],
		computedAtEpochMs: 1_700_000_030_000,
	},
} as const;

const WALLET_ADDRESS = /0x[0-9a-fA-F]{40}/;
const IDENTITY_KEYS = new Set([
	"wallet",
	"walletaddress",
	"address",
	"account",
	"accountid",
	"user",
	"userid",
	"email",
	"privy",
	"thirdweb",
]);

/** Where in `value` identity shows up, or null when it does not. */
function identityLeak(
	value: unknown,
	known: readonly string[],
	path = "frame",
): string | null {
	if (typeof value === "string") {
		if (WALLET_ADDRESS.test(value)) return `${path} holds a wallet address`;
		for (const k of known)
			if (k.length >= 6 && value.toLowerCase().includes(k.toLowerCase()))
				return `${path} holds the person's identity`;
		return null;
	}
	if (value === null || typeof value !== "object") return null;
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) {
			const leak = identityLeak(value[i], known, `${path}[${i}]`);
			if (leak) return leak;
		}
		return null;
	}
	for (const [key, v] of Object.entries(value)) {
		if (IDENTITY_KEYS.has(key.toLowerCase().replace(/[_-]/g, "")))
			return `${path}.${key} is an identity field`;
		const leak = identityLeak(v, known, `${path}.${key}`);
		if (leak) return leak;
	}
	return null;
}

async function ready(
	ctx: CaseContext,
	manifest?: AppManifestV1,
): Promise<ConformanceConnection> {
	const conn = await ctx.open(manifest ? { manifest } : undefined);
	await conn.hello();
	return conn;
}

const manifestWith = (over: Partial<AppManifestV1>): AppManifestV1 => ({
	...CONFORMANCE_MANIFEST,
	...over,
});

async function listAll(
	conn: ConformanceConnection,
	collection: string,
): Promise<RecordV1[]> {
	return (
		await conn.ok("records.list", {
			collection,
			limit: PROTOCOL_LIMITS.maxListLimit,
		})
	).records;
}

export const PROTOCOL_CONFORMANCE_CASES: readonly ConformanceCase[] =
	Object.freeze([
		{
			id: "handshake.negotiates_highest_shared_version",
			title: "hello settles the highest version both sides speak",
			async run(ctx) {
				const conn = await ctx.open();
				const offered = [...PROTOCOL_VERSIONS, 999];
				const result = await conn.hello(offered);
				const expected = negotiateProtocolVersion(
					offered,
					CONFORMANCE_MANIFEST.protocol.versions,
				);
				if (result.v !== expected)
					fail(`settled v ${result.v}; expected ${expected}`);
			},
		},
		{
			id: "handshake.no_shared_version",
			title: "hello with no shared version fails with protocol_mismatch",
			async run(ctx) {
				const conn = await ctx.open();
				await conn.error("hello", { versions: [999] }, "protocol_mismatch");
			},
		},
		{
			id: "handshake.not_ready_before_hello",
			title: "requests before hello fail with not_ready",
			async run(ctx) {
				const conn = await ctx.open();
				await conn.error(
					"records.get",
					{ collection: "journal", id: "a" },
					"not_ready",
					1,
				);
			},
		},
		{
			id: "handshake.version_must_match",
			title: "a request at another version fails with protocol_mismatch",
			async run(ctx) {
				const conn = await ready(ctx);
				await conn.error("sync.status", {}, "protocol_mismatch", 999);
			},
		},
		{
			id: "handshake.grants_what_the_manifest_declares",
			title: "hello reports the manifest's scopes and collections",
			async run(ctx) {
				const conn = await ctx.open();
				const result = await conn.hello();
				if (
					!same(
						[...result.scopes].sort(),
						[...CONFORMANCE_MANIFEST.scopes].sort(),
					)
				)
					fail(`scopes ${JSON.stringify(result.scopes)}`);
				const names = result.collections
					.map((c) => `${c.name}:${c.dataClass}:${c.merge}`)
					.sort();
				const want = CONFORMANCE_MANIFEST.collections
					.map((c) => `${c.name}:${c.dataClass}:${c.merge}`)
					.sort();
				if (!same(names, want))
					fail(`collections ${JSON.stringify(result.collections)}`);
			},
		},
		{
			id: "frames.unknown_op",
			title: "an unknown op fails with unknown_op",
			async run(ctx) {
				const conn = await ready(ctx);
				await conn.error("records.teleport", {}, "unknown_op");
			},
		},
		{
			id: "frames.invalid_params",
			title: "bad params fail with invalid_message",
			async run(ctx) {
				const conn = await ready(ctx);
				await conn.error(
					"records.list",
					{ collection: "journal", limit: 0 },
					"invalid_message",
				);
				await conn.error(
					"records.get",
					{ collection: "journal" },
					"invalid_message",
				);
			},
		},
		{
			id: "frames.response_echoes_request_id",
			title: "every response carries its request's id",
			async run(ctx) {
				const conn = await ctx.open();
				const response = await conn.raw({
					id: "echo-me",
					op: "hello",
					params: { versions: [...PROTOCOL_VERSIONS] },
				});
				if (response.id !== "echo-me") fail("id not echoed");
			},
		},
		{
			id: "frames.unanswerable_frames_are_dropped",
			title:
				"frames without a usable id get no answer, and the host keeps serving",
			async run(ctx) {
				const conn = await ctx.open();
				for (const frame of [
					null,
					42,
					"hello",
					{},
					{ id: 7, op: "hello" },
					{ id: "", op: "hello" },
				])
					conn.send(frame);
				await conn.hello();
				await conn.ok("sync.status", {});
			},
		},
		{
			id: "records.put_then_get_round_trips",
			title: "a stored record reads back unchanged",
			async run(ctx) {
				const conn = await ready(ctx);
				const data = {
					text: "slept well",
					n: 3,
					nested: { ok: true, list: [1, "two", null] },
				};
				const stored = await conn.ok("records.put", put("journal", "r1", data));
				if (
					stored.id !== "r1" ||
					stored.collection !== "journal" ||
					stored.dataClass !== 1
				)
					fail(`put returned ${JSON.stringify(stored)}`);
				const { record } = await conn.ok("records.get", {
					collection: "journal",
					id: "r1",
				});
				if (!record) fail("record not found after put");
				if (!same(record.data, data))
					fail(`data changed: ${JSON.stringify(record.data)}`);
				if (record.dataClass !== 1) fail("dataClass changed");
			},
		},
		{
			id: "records.put_is_idempotent",
			title: "repeating a put leaves one record",
			async run(ctx) {
				const conn = await ready(ctx);
				await conn.ok("records.put", put("events", "e1", { kind: "tap" }));
				await conn.ok("records.put", put("events", "e1", { kind: "tap" }));
				const rows = (await listAll(conn, "events")).filter(
					(r) => r.id === "e1",
				);
				if (rows.length !== 1) fail(`${rows.length} records with id e1`);
			},
		},
		{
			id: "records.put_upserts",
			title: "a put with an existing id replaces the record",
			async run(ctx) {
				const conn = await ready(ctx);
				const first = await conn.ok(
					"records.put",
					put("settings", "theme", "light"),
				);
				const second = await conn.ok(
					"records.put",
					put("settings", "theme", "dark"),
				);
				if (second.updatedAtMs < first.updatedAtMs)
					fail("updatedAtMs went backwards");
				const { record } = await conn.ok("records.get", {
					collection: "settings",
					id: "theme",
				});
				if (record?.data !== "dark")
					fail(`read ${JSON.stringify(record?.data)}`);
			},
		},
		{
			id: "records.undeclared_collection_denied",
			title: "collections the manifest does not declare are refused",
			async run(ctx) {
				const conn = await ready(ctx);
				await conn.error(
					"records.put",
					put("undeclared", "x", 1, 2),
					"scope_denied",
				);
				await conn.error(
					"records.get",
					{ collection: "undeclared", id: "x" },
					"scope_denied",
				);
				await conn.error(
					"records.list",
					{ collection: "undeclared" },
					"scope_denied",
				);
				await conn.error(
					"records.clear",
					{ collection: "undeclared" },
					"scope_denied",
				);
			},
		},
		{
			id: "records.scope_required",
			title: "an app without the records scope cannot store anything",
			async run(ctx) {
				const conn = await ready(
					ctx,
					manifestWith({ scopes: ["sync.request"], collections: [] }),
				);
				await conn.error("records.put", put("journal", "x", 1), "scope_denied");
			},
		},
		{
			id: "records.class_must_match_declaration",
			title: "a record's data class must match its collection",
			async run(ctx) {
				const conn = await ready(ctx);
				await conn.error(
					"records.put",
					put("journal", "x", 1, 2),
					"class_not_allowed",
				);
				await conn.error(
					"records.put",
					put("settings", "x", 1, 1),
					"class_not_allowed",
				);
			},
		},
		{
			id: "records.only_record_classes",
			title:
				"raw signal, and the retired classes 3 and 4, cannot be stored as records",
			async run(ctx) {
				const conn = await ready(ctx);
				for (const dataClass of [0, 3, 4, "external"])
					await conn.error(
						"records.put",
						{ record: { collection: "journal", id: "x", dataClass, data: 1 } },
						"invalid_message",
					);
			},
		},
		{
			id: "records.public_refuses_health_data",
			title:
				"the public class stores app data but refuses observations and metric-shaped data with class_not_allowed",
			async run(ctx) {
				const conn = await ready(ctx);
				await conn.ok(
					"records.put",
					put("leaderboard", "top", { name: "player one", points: 120 }),
				);
				await conn.error(
					"records.put",
					put("leaderboard", "obs", SAMPLE_OBSERVATION as unknown as JsonValue),
					"class_not_allowed",
				);
				await conn.error(
					"records.put",
					put("leaderboard", "hr", { rows: [{ name: "a", heartRate: 61 }] }),
					"class_not_allowed",
				);
				await conn.error(
					"records.put",
					put("leaderboard", "hrv", { player: { hrv_rmssd: 40, rmssd: 40 } }),
					"class_not_allowed",
				);
			},
		},
		{
			id: "records.size_limit",
			title: `data up to ${PROTOCOL_LIMITS.maxRecordBytes} bytes is stored; larger fails with payload_too_large`,
			async run(ctx) {
				const conn = await ready(ctx);
				const atLimit = "x".repeat(PROTOCOL_LIMITS.maxRecordBytes - 2);
				await conn.ok("records.put", put("settings", "big", atLimit));
				await conn.error(
					"records.put",
					put("settings", "big", `${atLimit}x`),
					"payload_too_large",
				);
			},
		},
		{
			id: "records.non_json_rejected",
			title: "data that is not plain JSON fails with invalid_message",
			async run(ctx) {
				const conn = await ready(ctx);
				await conn.error(
					"records.put",
					put("settings", "x", { n: Number.NaN } as never),
					"invalid_message",
				);
			},
		},
		{
			id: "records.get_missing_is_null",
			title: "reading a missing record returns null, not an error",
			async run(ctx) {
				const conn = await ready(ctx);
				const { record } = await conn.ok("records.get", {
					collection: "journal",
					id: "nope",
				});
				if (record !== null) fail("expected null");
			},
		},
		{
			id: "records.delete_is_idempotent",
			title: "delete removes one record and is safe to repeat",
			async run(ctx) {
				const conn = await ready(ctx);
				await conn.ok("records.put", put("journal", "d1", "a"));
				await conn.ok("records.put", put("journal", "d2", "b"));
				const first = await conn.ok("records.delete", {
					collection: "journal",
					id: "d1",
				});
				if (!first.deleted) fail("first delete reported nothing deleted");
				const { record } = await conn.ok("records.get", {
					collection: "journal",
					id: "d1",
				});
				if (record !== null) fail("record still readable after delete");
				const again = await conn.ok("records.delete", {
					collection: "journal",
					id: "d1",
				});
				if (again.deleted) fail("second delete reported a deletion");
				const other = await conn.ok("records.get", {
					collection: "journal",
					id: "d2",
				});
				if (!other.record) fail("delete removed another record");
			},
		},
		{
			id: "records.clear_touches_one_collection",
			title: "clear empties the named collection only",
			async run(ctx) {
				const conn = await ready(ctx);
				await conn.ok("records.put", put("journal", "j", 1));
				await conn.ok("records.put", put("settings", "s", 1));
				await conn.ok("records.clear", { collection: "journal" });
				if ((await listAll(conn, "journal")).length !== 0)
					fail("journal not cleared");
				if ((await listAll(conn, "settings")).length !== 1)
					fail("settings were touched");
			},
		},
		{
			id: "records.list_pages_cover_everything_once",
			title:
				"following cursors returns every record exactly once, oldest first",
			async run(ctx) {
				const conn = await ready(ctx);
				const ids = ["p1", "p2", "p3", "p4", "p5"];
				for (const id of ids)
					await conn.ok("records.put", put("events", id, id));
				const seen: RecordV1[] = [];
				let cursor: string | null | undefined;
				for (let page = 0; page < 10; page++) {
					const params: Record<string, unknown> = {
						collection: "events",
						limit: 2,
					};
					if (cursor) params.cursor = cursor;
					const result = await conn.ok("records.list", params);
					if (result.records.length > 2) fail("page exceeded the limit");
					seen.push(...result.records);
					cursor = result.cursor;
					if (cursor === null) break;
				}
				if (cursor !== null) fail("cursor never ended");
				const got = seen.map((r) => r.id);
				if (!same([...got].sort(), ids))
					fail(`pages returned ${JSON.stringify(got)}`);
				for (let i = 1; i < seen.length; i++)
					if ((seen[i]?.updatedAtMs ?? 0) < (seen[i - 1]?.updatedAtMs ?? 0))
						fail("not oldest first");
			},
		},
		{
			id: "records.list_since_filters",
			title: "since returns only records written at or after it",
			async run(ctx) {
				const conn = await ready(ctx);
				const a = await conn.ok("records.put", put("events", "s1", 1));
				await conn.ok("records.put", put("events", "s2", 2));
				const all = await conn.ok("records.list", {
					collection: "events",
					since: a.updatedAtMs,
				});
				if (all.records.length !== 2)
					fail(`since ${a.updatedAtMs} returned ${all.records.length}`);
				const latest = Math.max(...all.records.map((r) => r.updatedAtMs));
				const none = await conn.ok("records.list", {
					collection: "events",
					since: latest + 1,
				});
				if (none.records.length !== 0)
					fail("since after the newest returned records");
			},
		},
		{
			id: "records.apps_are_isolated",
			title: "one app never sees another app's records",
			async run(ctx) {
				const a = await ready(ctx);
				await a.ok("records.put", put("journal", "secret", "mine"));
				const b = await ready(ctx);
				const { record } = await b.ok("records.get", {
					collection: "journal",
					id: "secret",
				});
				if (record !== null) fail("another app read the record");
				if ((await listAll(b, "journal")).length !== 0)
					fail("another app listed the record");
				await b.ok("records.clear", { collection: "journal" });
				const still = await a.ok("records.get", {
					collection: "journal",
					id: "secret",
				});
				if (!still.record) fail("another app's clear removed the record");
			},
		},
		{
			id: "records.persist_across_connections",
			title: "an app's records survive reconnecting",
			async run(ctx) {
				const appId = ctx.newAppId();
				const first = await ctx.open({ appId });
				await first.hello();
				await first.ok("records.put", put("settings", "k", "v"));
				first.close();
				const second = await ctx.open({ appId });
				await second.hello();
				const { record } = await second.ok("records.get", {
					collection: "settings",
					id: "k",
				});
				if (record?.data !== "v") fail("record lost on reconnect");
			},
		},
		{
			id: "identity.never_exposed",
			title:
				"no frame the app receives carries a wallet address, account id or other identity",
			async run(ctx) {
				const conn = await ctx.open();
				await conn.hello();
				await conn.ok("sync.status", {});
				await conn.request("sync.request", {});
				await conn.ok("records.put", put("settings", "s", { theme: "dark" }));
				await conn.ok("records.put", put("journal", "j", "a quiet day"));
				await conn.ok("records.get", { collection: "settings", id: "s" });
				await listAll(conn, "journal");
				await conn.request("records.get", { collection: "nope", id: "x" });
				for (const frame of conn.received) {
					const leak = identityLeak(frame, ctx.identityValues);
					if (leak) fail(`${leak}: ${JSON.stringify(frame)}`);
				}
			},
		},
		{
			id: "sync.status_is_well_formed",
			title: "sync.status answers with a known state",
			async run(ctx) {
				const conn = await ready(ctx);
				await conn.ok("sync.status", {});
			},
		},
		{
			id: "sync.request_needs_scope",
			title:
				"sync.request without the sync.request scope fails with scope_denied",
			async run(ctx) {
				const conn = await ready(ctx, manifestWith({ scopes: ["records"] }));
				await conn.error("sync.request", {}, "scope_denied");
			},
		},
		{
			id: "observations.hello_lists_reports",
			title: "hello lists the metrics the manifest lets the app report",
			async run(ctx) {
				const conn = await ctx.open({ manifest: REPORTS_MANIFEST });
				const hello = await conn.hello();
				if (!same(hello.reports, REPORTS_MANIFEST.reports))
					fail(`hello reports ${JSON.stringify(hello.reports)}`);
			},
		},
		{
			id: "observations.report_needs_scope",
			title: "observations.report without its scope fails with scope_denied",
			async run(ctx) {
				// A valid manifest cannot declare reports without the scope, so
				// this is the base manifest: no scope, nothing declared.
				const conn = await ready(ctx);
				await conn.error(
					"observations.report",
					{ observations: [report("a")] },
					"scope_denied",
				);
			},
		},
		{
			id: "observations.undeclared_metric_denied",
			title: "a value for a metric the manifest does not declare is refused",
			async run(ctx) {
				const conn = await ready(ctx, REPORTS_MANIFEST);
				await conn.error(
					"observations.report",
					{ observations: [report("a"), report("b", "game.score")] },
					"scope_denied",
				);
			},
		},
		{
			id: "observations.report_accepted",
			title:
				"declared values are accepted, and reporting one again replaces it",
			async run(ctx) {
				const conn = await ready(ctx, REPORTS_MANIFEST);
				const first = await conn.ok("observations.report", {
					observations: [report("a"), report("b")],
				});
				if (first.accepted !== 2) fail(`accepted ${first.accepted} of 2`);
				const again = await conn.ok("observations.report", {
					observations: [report("a", "affect.calm", 0.8)],
				});
				if (again.accepted !== 1) fail(`accepted ${again.accepted} of 1`);
			},
		},
		{
			id: "observations.malformed_refused",
			title:
				"malformed values, too many values and an app-chosen source are refused",
			async run(ctx) {
				const conn = await ready(ctx, REPORTS_MANIFEST);
				for (const observations of [
					[{ ...report("a"), value: "high" }],
					[{ ...report("a"), quality: 2 }],
					[{ ...report("a"), source: { kind: "camera" } }],
					[{ ...report("a"), appId: "someone-else" }],
					[report("a"), report("a")],
					Array.from({ length: 101 }, (_, i) => report(`r${i}`)),
					[],
				])
					await conn.error(
						"observations.report",
						{ observations },
						"invalid_message",
					);
			},
		},
		{
			id: "observations.labeled_by_the_host",
			title:
				"stored reports are labeled app-reported under the reporting app (checked when the target exposes them)",
			async run(ctx) {
				const appId = ctx.newAppId();
				const conn = await ctx.open({ manifest: REPORTS_MANIFEST, appId });
				await conn.hello();
				await conn.ok("observations.report", { observations: [report("a")] });
				const stored = await ctx.reportedObservations?.(appId);
				if (stored === undefined) return;
				if (stored.length !== 1) fail(`stored ${stored.length} observations`);
				const [o] = stored;
				if (o?.source.kind !== "app-reported" || o.source.appId !== appId)
					fail(`stored source ${JSON.stringify(o?.source)}`);
				if (o.metricId !== "affect.calm" || o.value !== 0.6)
					fail("stored value differs from the report");
			},
		},
	]);

/** Runs the suite (or `only` some cases) and reports every result. */
export async function runProtocolConformance(
	target: ConformanceTarget,
	options: ConformanceOptions = {},
): Promise<ConformanceReport> {
	const timeoutMs = options.timeoutMs ?? 2000;
	const cases = options.only
		? PROTOCOL_CONFORMANCE_CASES.filter((c) => options.only?.includes(c.id))
		: PROTOCOL_CONFORMANCE_CASES;
	const report: ConformanceReport = { passed: [], failed: [] };
	let apps = 0;

	for (const testCase of cases) {
		const opened: ConformanceConnection[] = [];
		// App ids stay within the opaque-id alphabet, as `App.id` does.
		const prefix = `conformance-${Date.now().toString(36)}-${testCase.id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
		const ctx: CaseContext = {
			identityValues: target.identityValues ?? [],
			reportedObservations: target.reportedObservations
				? (appId) => Promise.resolve(target.reportedObservations?.(appId) ?? [])
				: undefined,
			newAppId: () => `${prefix}-${++apps}`,
			async open(o = {}) {
				const transport = await target.connect({
					manifest: o.manifest ?? CONFORMANCE_MANIFEST,
					appId: o.appId ?? ctx.newAppId(),
				});
				const conn = new ConformanceConnection(transport, timeoutMs);
				opened.push(conn);
				return conn;
			},
		};
		try {
			await testCase.run(ctx);
			report.passed.push(testCase.id);
		} catch (error) {
			report.failed.push({
				id: testCase.id,
				error: error instanceof Error ? error.message : String(error),
			});
		} finally {
			for (const conn of opened) conn.close();
		}
	}
	return report;
}
