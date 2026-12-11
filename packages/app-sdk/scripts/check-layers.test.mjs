import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkLayers, LAYERS } from "./check-layers.mjs";

function fixture(files) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "app-sdk-layers-"));
	for (const [rel, body] of Object.entries(files)) {
		const abs = path.join(root, rel);
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		fs.writeFileSync(abs, body);
	}
	return root;
}

test("layer order is protocol, sessions/analytics, storage/score, main, dev", () => {
	assert.deepEqual(LAYERS, {
		protocol: 0,
		sessions: 1,
		analytics: 1,
		storage: 2,
		score: 2,
		main: 3,
		dev: 4,
	});
});

test("imports from strictly lower layers are allowed", () => {
	const src = fixture({
		"protocol/index.ts": "export const v = 1;\n",
		"sessions/index.ts": 'import { v } from "../protocol/index";\n',
		"storage/index.ts":
			'import "../protocol";\nexport * from "../sessions/index";\n',
		"index.ts": 'export { v } from "./protocol/index";\n',
		"dev/index.ts": 'import * as main from "../index";\n',
	});
	assert.deepEqual(checkLayers(src), []);
});

test("imports within the same layer are allowed", () => {
	const src = fixture({
		"storage/a.ts": 'import { b } from "./b";\n',
		"storage/b.ts": "export const b = 1;\n",
	});
	assert.deepEqual(checkLayers(src), []);
});

test("an upward import is reported", () => {
	const src = fixture({
		"protocol/index.ts": 'import { s } from "../storage/index";\n',
		"storage/index.ts": "export const s = 1;\n",
	});
	const violations = checkLayers(src);
	assert.equal(violations.length, 1);
	assert.match(violations[0], /protocol\/index\.ts.*protocol.*storage/);
});

test("imports between sibling layers of equal rank are reported", () => {
	const src = fixture({
		"sessions/index.ts": "export const s = 1;\n",
		"analytics/index.ts": 'import { s } from "../sessions/index";\n',
	});
	assert.equal(checkLayers(src).length, 1);
});

test("dynamic imports and self-package subpaths are checked", () => {
	const src = fixture({
		"protocol/index.ts":
			'const m = await import("../dev/index");\nimport "@elata-biosciences/app-sdk/score";\n',
		"dev/index.ts": "export {};\n",
	});
	assert.equal(checkLayers(src).length, 2);
});

test("the self-package root import counts as the main layer", () => {
	const src = fixture({
		"storage/index.ts": 'import "@elata-biosciences/app-sdk";\n',
	});
	assert.equal(checkLayers(src).length, 1);
});

test("files in an unknown directory are reported", () => {
	const src = fixture({ "misc/index.ts": "export {};\n" });
	const violations = checkLayers(src);
	assert.equal(violations.length, 1);
	assert.match(violations[0], /not in a known layer/);
});

test("test files are ignored", () => {
	const src = fixture({
		"protocol/__tests__/x.test.ts": 'import "../../dev/index";\n',
		"protocol/y.test.ts": 'import "../dev/index";\n',
	});
	assert.deepEqual(checkLayers(src), []);
});

test("the real package source passes", () => {
	const src = path.join(import.meta.dirname, "..", "src");
	assert.deepEqual(checkLayers(src), []);
});
