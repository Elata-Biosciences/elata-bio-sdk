import {
	DATA_CLASSES,
	DATA_CLASS_INFO,
	PROTOCOL_ERROR_CODES,
	PROTOCOL_VERSIONS,
	ProtocolError,
	RECORD_DATA_CLASSES,
	isDataClass,
	isProtocolErrorCode,
	isRetryableProtocolError,
	negotiateProtocolVersion,
} from "../index";

describe("protocol version negotiation", () => {
	it("picks the highest version both sides support", () => {
		expect(negotiateProtocolVersion([1, 2, 3], [2, 3, 4])).toBe(3);
	});

	it("returns null when nothing is shared", () => {
		expect(negotiateProtocolVersion([2], [1])).toBeNull();
		expect(negotiateProtocolVersion([], [1])).toBeNull();
	});

	it("ignores entries that are not positive integers", () => {
		expect(
			negotiateProtocolVersion([0, -1, 1.5, Number.NaN, 1] as number[], [1]),
		).toBe(1);
	});

	it("defaults to the versions this package speaks", () => {
		expect(negotiateProtocolVersion([...PROTOCOL_VERSIONS])).toBe(
			Math.max(...PROTOCOL_VERSIONS),
		);
	});
});

describe("data classes", () => {
	it("defines exactly classes 0, 1, 2 and public", () => {
		expect(Object.values(DATA_CLASSES)).toEqual([0, 1, 2, "public"]);
		for (const c of [0, 1, 2, "public"] as const) {
			expect(DATA_CLASS_INFO[c].name.length).toBeGreaterThan(0);
		}
	});

	it("keeps raw signal on the device", () => {
		expect(DATA_CLASS_INFO[DATA_CLASSES.RAW_SIGNAL].home).toBe("device");
	});

	it("lets apps store records only as class 1, 2 or public", () => {
		expect([...RECORD_DATA_CLASSES]).toEqual([1, 2, "public"]);
	});

	it("recognises data classes, and no longer the retired 3 and 4", () => {
		expect(isDataClass(0)).toBe(true);
		expect(isDataClass("public")).toBe(true);
		expect(isDataClass(3)).toBe(false);
		expect(isDataClass(4)).toBe(false);
		expect(isDataClass("1")).toBe(false);
	});
});

describe("error codes", () => {
	it("has no duplicates", () => {
		expect(new Set(PROTOCOL_ERROR_CODES).size).toBe(
			PROTOCOL_ERROR_CODES.length,
		);
	});

	it("marks only transient failures as retryable", () => {
		expect(isRetryableProtocolError("rate_limited")).toBe(true);
		expect(isRetryableProtocolError("storage_unavailable")).toBe(true);
		expect(isRetryableProtocolError("internal")).toBe(true);
		expect(isRetryableProtocolError("scope_denied")).toBe(false);
		expect(isRetryableProtocolError("invalid_message")).toBe(false);
	});

	it("recognises codes", () => {
		expect(isProtocolErrorCode("scope_denied")).toBe(true);
		expect(isProtocolErrorCode("nope")).toBe(false);
	});

	it("carries the code and retryability on the error", () => {
		const transient = new ProtocolError("rate_limited");
		expect(transient.code).toBe("rate_limited");
		expect(transient.retryable).toBe(true);
		expect(transient).toBeInstanceOf(Error);
		expect(new ProtocolError("handshake_timeout").retryable).toBe(false);
	});
});
