/** Plain JSON values and the small validation result type the protocol uses. */

export type JsonValue =
	| null
	| boolean
	| number
	| string
	| JsonValue[]
	| { [key: string]: JsonValue };

export type Validation<T> =
	| { ok: true; value: T }
	| { ok: false; issues: string[] };

export const MAX_JSON_DEPTH = 32;

/**
 * True for values that survive a JSON round trip unchanged: no `undefined`,
 * non-finite numbers, functions, bigints, cycles, or non-plain objects such as
 * `Date` and `Map`, which structured clone would carry but JSON would not.
 */
export function isJsonValue(value: unknown): value is JsonValue {
	return check(value, 0, new Set());
}

function check(value: unknown, depth: number, seen: Set<object>): boolean {
	if (value === null) return true;
	switch (typeof value) {
		case "boolean":
		case "string":
			return true;
		case "number":
			return Number.isFinite(value);
		case "object":
			break;
		default:
			return false;
	}
	if (depth >= MAX_JSON_DEPTH) return false;
	const obj = value as object;
	if (seen.has(obj)) return false;
	seen.add(obj);
	let ok: boolean;
	if (Array.isArray(obj)) {
		ok = obj.every((item) => check(item, depth + 1, seen));
	} else {
		ok =
			hasPlainPrototype(obj) &&
			Object.values(obj).every((item) => check(item, depth + 1, seen));
	}
	seen.delete(obj);
	return ok;
}

/** UTF-8 byte length of the value's JSON text. */
export function jsonByteLength(value: JsonValue): number {
	return new TextEncoder().encode(JSON.stringify(value)).length;
}

export function isPlainObject(
	value: unknown,
): value is Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		return false;
	return hasPlainPrototype(value);
}

/**
 * True for objects made by an object literal or JSON.parse, in any realm.
 * Data that crossed a MessagePort or structuredClone may carry another
 * realm's Object.prototype, so identity with ours is not the test.
 */
function hasPlainPrototype(value: object): boolean {
	if (Object.prototype.toString.call(value) !== "[object Object]") return false;
	const proto = Object.getPrototypeOf(value);
	return proto === null || Object.getPrototypeOf(proto) === null;
}

/** Names of keys outside `allowed`, so typos fail instead of passing silently. */
export function unknownKeys(
	value: Record<string, unknown>,
	allowed: readonly string[],
): string[] {
	return Object.keys(value).filter((k) => !allowed.includes(k));
}
