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

function caretSatisfies(range: string, version: string): boolean {
	if (!range.startsWith("^")) {
		throw new Error(`Unsupported peer range ${range}; use a caret range`);
	}
	const [rMajor, rMinor, rPatch] = parse(range.slice(1));
	const [major, minor, patch] = parse(version);
	const atLeast =
		major > rMajor ||
		(major === rMajor &&
			(minor > rMinor || (minor === rMinor && patch >= rPatch)));
	if (rMajor > 0) return major === rMajor && atLeast;
	if (rMinor > 0) return major === 0 && minor === rMinor && atLeast;
	return major === 0 && minor === 0 && patch === rPatch;
}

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
			expect(caretSatisfies(range, version)).toBe(true);
		},
	);
});
