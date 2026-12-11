/**
 * Protocol versioning. The protocol carries its own integer version,
 * negotiated at handshake and independent of the npm package version: a
 * package release can add helpers without changing the wire, and a host can
 * keep serving app bundles built against an older package.
 */

export const PROTOCOL_NAME = "elata.app" as const;

/** Wire versions this package speaks, oldest first. */
export const PROTOCOL_VERSIONS: readonly number[] = Object.freeze([1]);

function isVersion(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value > 0;
}

export function isProtocolVersionList(value: unknown): value is number[] {
	return (
		Array.isArray(value) &&
		value.length > 0 &&
		value.length <= 16 &&
		value.every(isVersion)
	);
}

/**
 * The highest version both sides support, or `null` when they share none.
 * Entries that are not positive integers are ignored.
 */
export function negotiateProtocolVersion(
	offered: readonly number[],
	supported: readonly number[] = PROTOCOL_VERSIONS,
): number | null {
	const ours = new Set(supported.filter(isVersion));
	let best: number | null = null;
	for (const v of offered) {
		if (isVersion(v) && ours.has(v) && (best === null || v > best)) best = v;
	}
	return best;
}
