#!/usr/bin/env node
// Checks that every subpath export in package.json points at a built file
// with its type declarations, and that each one loads as Node ESM.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const packageRoot = process.cwd();
const pkg = JSON.parse(
	fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"),
);

for (const [subpath, target] of Object.entries(pkg.exports)) {
	for (const key of ["types", "import"]) {
		const file = path.join(packageRoot, target[key]);
		assert.ok(fs.existsSync(file), `${subpath} (${key}): missing ${file}`);
	}
	await import(pathToFileURL(path.join(packageRoot, target.import)).href);
}

console.log(
	`dist ESM OK: ${Object.keys(pkg.exports).length} entry points load`,
);
