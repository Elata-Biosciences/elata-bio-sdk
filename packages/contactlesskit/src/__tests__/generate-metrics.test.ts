import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

/**
 * The generator on a small catalog in the host's file shape. Entries not for
 * apps must never reach the kit, and fields an app may not see are dropped.
 */
const script = path.join(__dirname, "..", "..", "scripts", "generate-metrics.mjs");

const metric = (over: Record<string, unknown>) => ({
	version: 1,
	capability: "camera",
	unit: "ratio",
	group: "camera.heart",
	audience: "apps",
	producer: "secret.producer",
	held: null,
	measurementClass: "measured",
	evidenceBasis: "direct-observable",
	status: "experimental",
	claimLevel: "no-claim",
	labStatus: "research",
	evidenceStatus: "unvalidated",
	...over,
});

const catalog = (metrics: object[], features: object[] = []) =>
	[
		"// @generated",
		"import type { X } from './x';",
		"export const CATALOG_SOURCE = {} as const;",
		"export const GENERATED_METRICS: readonly X[] = [",
		...metrics.map((m) => `  ${JSON.stringify(m)},`),
		"];",
		"export const GENERATED_FEATURES: readonly X[] = [",
		...features.map((f) => `  ${JSON.stringify(f)},`),
		"];",
		"",
	].join("\n");

function run(text: string, ranges?: object): string {
	const dir = mkdtempSync(path.join(tmpdir(), "ck-gen-"));
	const input = path.join(dir, "catalog.generated.ts");
	const out = path.join(dir, "generated-metrics.ts");
	writeFileSync(input, text);
	const args = [script, "--catalog", input, "--out", out];
	if (ranges) {
		const file = path.join(dir, "ranges.json");
		writeFileSync(file, JSON.stringify(ranges));
		args.push("--ranges", file);
	}
	execFileSync(process.execPath, args, { stdio: "pipe" });
	return readFileSync(out, "utf8");
}

describe("generate-metrics", () => {
	const text = catalog(
		[
			metric({ id: "rppg.b", unit: "bpm", range: [40, 180] }),
			metric({ id: "rppg.a", held: "some-class" }),
			metric({ id: "face.code", group: "camera.body", unit: "code", labels: ["x", "y"] }),
			metric({ id: "looks.hidden", group: "camera.secret", audience: "host-only" }),
			metric({ id: "diag.never", group: "diag", audience: "never" }),
			metric({ id: "eeg.later", group: "headband.eeg", capability: "headband", audience: "later" }),
		],
		[
			{ kind: "face.k", kindVersion: 1, capability: "camera", group: "camera.body", audience: "apps", producer: "p", held: null, shape: [3] },
			{ kind: "hidden.k", kindVersion: 1, capability: "camera", group: "camera.secret", audience: "host-only", producer: "p", held: null, shape: [3] },
		],
	);

	it("keeps only entries for apps", () => {
		const out = run(text);
		for (const id of ["rppg.a", "rppg.b", "face.code", "face.k"]) expect(out).toContain(`"${id}"`);
		for (const hidden of ["looks.hidden", "camera.secret", "diag.never", "eeg.later", "headband", "hidden.k"])
			expect(out).not.toContain(hidden);
	});

	it("drops what an app may not see", () => {
		const out = run(text);
		for (const word of ["producer", "secret.producer", "held", "some-class", "labStatus", "measurementClass", "audience"])
			expect(out).not.toContain(word);
	});

	it("marks what production serves, and keeps ranges and code labels", () => {
		const out = run(text, { "rppg.a": [0, 1] });
		expect(out).toMatch(/"rppg\.a": \{[^}]*range: \[0, 1\][^}]*servedByDefault: false/s);
		expect(out).toMatch(/"rppg\.b": \{[^}]*range: \[40, 180\][^}]*servedByDefault: true/s);
		expect(out).toMatch(/"face\.code": \{[^}]*labels: \["x", "y"\]/s);
	});

	it("fails on a group that spans two sensors", () => {
		const bad = catalog([
			metric({ id: "a.one" }),
			metric({ id: "a.two", capability: "microphone" }),
		]);
		expect(() => run(bad)).toThrow();
	});
});
