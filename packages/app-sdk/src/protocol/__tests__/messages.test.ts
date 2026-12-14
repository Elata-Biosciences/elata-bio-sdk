import {
	PROTOCOL_LIMITS,
	isJsonValue,
	parseClientRequest,
	parseHostMessage,
	validateRecordPut,
	validateRecord,
} from "../index";

const put = (over: Record<string, unknown> = {}) => ({
	collection: "journal",
	id: "0190f1c2-aaaa-7bbb-8ccc-123456789abc",
	dataClass: 1,
	data: { text: "slept well", tags: ["sleep"], n: 3, ok: true, none: null },
	...over,
});

describe("JSON values", () => {
	it("accepts plain JSON", () => {
		expect(isJsonValue({ a: [1, "x", null, true, { b: 2 }] })).toBe(true);
	});

	it.each([
		["undefined", undefined],
		["NaN", Number.NaN],
		["Infinity", Number.POSITIVE_INFINITY],
		["a function", () => 1],
		["a Date", new Date(0)],
		["a Map", new Map()],
		["a nested undefined", { a: undefined }],
		["a bigint", BigInt(1)],
	])("rejects %s", (_label, value) => {
		expect(isJsonValue(value)).toBe(false);
	});

	it("accepts plain objects copied from another realm", () => {
		expect(isJsonValue(structuredClone({ a: { b: [1] } }))).toBe(true);
		expect(isJsonValue(Object.create(null))).toBe(true);
	});

	it("rejects class instances", () => {
		class Point {
			x = 1;
		}
		expect(isJsonValue(new Point())).toBe(false);
	});

	it("rejects structures nested deeper than the limit", () => {
		let deep: unknown = 1;
		for (let i = 0; i <= PROTOCOL_LIMITS.maxJsonDepth; i++) deep = [deep];
		expect(isJsonValue(deep)).toBe(false);
	});

	it("rejects cycles without overflowing", () => {
		const a: Record<string, unknown> = {};
		a.self = a;
		expect(isJsonValue(a)).toBe(false);
	});
});

describe("record put validation", () => {
	it("accepts a well-formed put", () => {
		const result = validateRecordPut(put());
		expect(result.ok).toBe(true);
	});

	it.each([
		["an uppercase collection", { collection: "Journal" }],
		["an empty collection", { collection: "" }],
		["a long collection", { collection: `a${"b".repeat(64)}` }],
		["an empty id", { id: "" }],
		["an id with a slash", { id: "a/b" }],
		["a long id", { id: "a".repeat(129) }],
		["raw signal", { dataClass: 0 }],
		["a platform aggregate", { dataClass: 3 }],
		["an external class", { dataClass: 4 }],
		["missing data", { data: undefined }],
		["non-JSON data", { data: { x: Number.NaN } }],
	])("rejects %s", (_label, over) => {
		const result = validateRecordPut(put(over));
		expect(result.ok).toBe(false);
	});

	it("rejects unknown fields so typos do not pass silently", () => {
		expect(validateRecordPut({ ...put(), clas: 1 }).ok).toBe(false);
	});
});

describe("stored record validation", () => {
	it("accepts what a host returns", () => {
		const record = {
			schema: "elata.record/v1",
			...put(),
			updatedAtMs: 1_700_000_000_000,
		};
		expect(validateRecord(record).ok).toBe(true);
		expect(validateRecord({ ...record, updatedAtMs: -1 }).ok).toBe(false);
		expect(validateRecord({ ...record, schema: "x" }).ok).toBe(false);
	});
});

describe("client request parsing", () => {
	it("parses hello without a negotiated version", () => {
		const parsed = parseClientRequest({
			id: "1",
			op: "hello",
			params: { versions: [1] },
		});
		expect(parsed).toEqual({
			ok: true,
			request: { id: "1", op: "hello", params: { versions: [1] } },
		});
	});

	it("parses a put at the negotiated version", () => {
		const parsed = parseClientRequest(
			{ v: 1, id: "2", op: "records.put", params: { record: put() } },
			1,
		);
		expect(parsed.ok).toBe(true);
	});

	it("answers not_ready before hello", () => {
		const parsed = parseClientRequest({
			v: 1,
			id: "2",
			op: "records.get",
			params: { collection: "journal", id: "x" },
		});
		expect(parsed).toMatchObject({ ok: false, id: "2", code: "not_ready" });
	});

	it("answers protocol_mismatch for another version", () => {
		const parsed = parseClientRequest(
			{ v: 2, id: "3", op: "sync.status", params: {} },
			1,
		);
		expect(parsed).toMatchObject({
			ok: false,
			id: "3",
			code: "protocol_mismatch",
		});
	});

	it("answers unknown_op for an op it does not know", () => {
		const parsed = parseClientRequest(
			{ v: 1, id: "4", op: "records.teleport", params: {} },
			1,
		);
		expect(parsed).toMatchObject({ ok: false, id: "4", code: "unknown_op" });
	});

	it("answers invalid_message for bad params, keeping the id", () => {
		const parsed = parseClientRequest(
			{ v: 1, id: "5", op: "records.list", params: { limit: 0 } },
			1,
		);
		expect(parsed).toMatchObject({
			ok: false,
			id: "5",
			code: "invalid_message",
		});
	});

	it("returns a null id when the frame cannot be answered", () => {
		for (const frame of [null, 7, "x", {}, { id: "" }, { id: 3, op: "hello" }]) {
			const parsed = parseClientRequest(frame, 1);
			expect(parsed).toMatchObject({ ok: false, id: null });
		}
	});

	it("bounds list limits", () => {
		const ok = (limit: unknown) =>
			parseClientRequest(
				{
					v: 1,
					id: "6",
					op: "records.list",
					params: { collection: "journal", limit },
				},
				1,
			).ok;
		expect(ok(1)).toBe(true);
		expect(ok(PROTOCOL_LIMITS.maxListLimit)).toBe(true);
		expect(ok(PROTOCOL_LIMITS.maxListLimit + 1)).toBe(false);
		expect(ok(1.5)).toBe(false);
	});
});

describe("host message parsing", () => {
	it("parses success and error responses", () => {
		expect(parseHostMessage({ id: "1", ok: true, result: {} }).ok).toBe(true);
		expect(
			parseHostMessage({
				id: "1",
				ok: false,
				error: { code: "scope_denied", message: "no" },
			}).ok,
		).toBe(true);
	});

	it("parses sync status events", () => {
		expect(
			parseHostMessage({
				event: "sync.status",
				data: { state: "off" },
			}).ok,
		).toBe(true);
	});

	it("reads an error with an unknown code as internal and keeps its message", () => {
		const parsed = parseHostMessage({
			id: "1",
			ok: false,
			error: { code: "boom", message: "it broke", detail: "in_use" },
		});
		expect(parsed).toEqual({
			ok: true,
			value: {
				id: "1",
				ok: false,
				error: { code: "internal", message: "it broke", detail: "in_use" },
			},
		});
	});

	it("drops an error detail that is too long or not a string and keeps the response", () => {
		for (const detail of ["x".repeat(65), "", 7, {}]) {
			expect(
				parseHostMessage({
					id: "1",
					ok: false,
					error: { code: "not_found", message: "gone", detail },
				}),
			).toEqual({
				ok: true,
				value: {
					id: "1",
					ok: false,
					error: { code: "not_found", message: "gone" },
				},
			});
		}
	});

	it("reads an error that carries no usable code or message as internal", () => {
		expect(parseHostMessage({ id: "1", ok: false, error: {} })).toEqual({
			ok: true,
			value: { id: "1", ok: false, error: { code: "internal" } },
		});
	});

	it("rejects malformed frames", () => {
		expect(parseHostMessage({ id: "1", ok: false }).ok).toBe(false);
		expect(parseHostMessage({ id: "1", ok: "yes" }).ok).toBe(false);
		expect(parseHostMessage({ event: "sync.status", data: {} }).ok).toBe(false);
		expect(parseHostMessage(null).ok).toBe(false);
	});
});
