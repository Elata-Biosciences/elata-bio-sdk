/**
 * The host the conformance tests run against: `app-sdk/dev`'s in-memory host,
 * with the identity and clock the tests expect. Each fault breaks one rule on
 * purpose, so the tests can check that the suite notices.
 */
import { createDevTarget } from "../../dev/host";
import type { DevHostFaults, DevTarget } from "../../dev/host";
import type { SyncStatusV1 } from "../index";

export type Faults = DevHostFaults;

/** The identity this fixture holds for the person; the suite checks it never leaks. */
export const REFERENCE_IDENTITY = Object.freeze([
	"0x1234567890abcdef1234567890abcdef12345678",
	"cluser0000000000000000001",
]);

export function createReferenceTarget(
	faults: Partial<Faults> = {},
	sync: SyncStatusV1 = { state: "off" },
): DevTarget {
	return createDevTarget({
		faults,
		sync,
		identityValues: REFERENCE_IDENTITY,
		now: () => 1_700_000_000_000,
	});
}
