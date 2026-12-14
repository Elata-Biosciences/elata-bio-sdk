/**
 * @jest-environment node
 */
// This package does not ship @types/node, so declare the two Node globals
// this test needs. ts-jest compiles tests to CommonJS, where both exist.
declare const require: (id: string) => unknown;
declare const __dirname: string;

const { readFileSync } = require("node:fs") as {
	readFileSync: (path: string, encoding: "utf8") => string;
};
const { resolve } = require("node:path") as {
	resolve: (...segments: string[]) => string;
};

// Peer ranges must accept the versions of the sibling packages in this
// workspace. Unit tests mock those packages, so a stale range (for example
// ^0.2.1 while eeg-web is 0.12.x) would otherwise only show up as an npm
// ETARGET/ERESOLVE failure for consumers.

const packagesDir = resolve(__dirname, "../../..");
const ownManifest = JSON.parse(
	readFileSync(resolve(__dirname, "../../package.json"), "utf8"),
) as { peerDependencies?: Record<string, string> };

const parse = (version: string): number[] =>
	version.split("-")[0].split(".").map(Number);

const compare = (a: number[], b: number[]): number => {
	for (let i = 0; i < 3; i++) {
		const d = (a[i] ?? 0) - (b[i] ?? 0);
		if (d !== 0) return d;
	}
	return 0;
};

// Accepts the two range shapes this repo uses for peers: a caret range
// ("^0.12.0") or a bounded range (">=0.12.0 <1.0.0").
function rangeSatisfies(range: string, version: string): boolean {
	const v = parse(version);
	if (range.startsWith("^")) {
		const [rMajor, rMinor, rPatch] = parse(range.slice(1));
		const [major, minor, patch] = v;
		const atLeast = compare(v, [rMajor, rMinor, rPatch]) >= 0;
		if (rMajor > 0) return major === rMajor && atLeast;
		if (rMinor > 0) return major === 0 && minor === rMinor && atLeast;
		return major === 0 && minor === 0 && patch === rPatch;
	}
	const comparators = range.trim().split(/\s+/);
	for (const comparator of comparators) {
		const match = /^(>=|<)(\d+\.\d+\.\d+)$/.exec(comparator);
		if (!match) {
			throw new Error(
				`Unsupported peer range ${range}; use a caret or ">=x.y.z <x.y.z" range`,
			);
		}
		const cmp = compare(v, parse(match[2]));
		if (match[1] === ">=" ? cmp < 0 : cmp >= 0) return false;
	}
	return true;
}

// Ranges that stop at the next major keep an out-of-range release of a
// sibling from silently becoming a major bump of this package (see
// .changeset/config.json), and keep consumers off an unreleased 1.0.

describe("peerDependencies", () => {
	const peers = Object.entries(ownManifest.peerDependencies ?? {}).filter(
		([name]) => name.startsWith("@elata-biosciences/"),
	);

	it("declares workspace peers", () => {
		expect(peers.length).toBeGreaterThan(0);
	});

	it.each(peers)(
		"%s range %s accepts the workspace version",
		(name, range) => {
			const dir = name.replace("@elata-biosciences/", "");
			const { version } = JSON.parse(
				readFileSync(resolve(packagesDir, dir, "package.json"), "utf8"),
			) as { version: string };
			expect(rangeSatisfies(range, version)).toBe(true);
		},
	);

	it.each([
		[">=0.12.0 <1.0.0", "0.12.0", true],
		[">=0.12.0 <1.0.0", "0.15.3", true],
		[">=0.12.0 <1.0.0", "0.11.9", false],
		[">=0.12.0 <1.0.0", "1.0.0", false],
		["^0.12.0", "0.13.0", false],
	])("range %s and version %s: %s", (range, version, expected) => {
		expect(rangeSatisfies(range, version)).toBe(expected);
	});

	it.each(peers)("%s range is bounded below the next major", (_name, range) => {
		expect(rangeSatisfies(range, "1.0.0")).toBe(false);
	});
});
