#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const packageRoot = process.cwd();
const distIndex = path.join(packageRoot, "dist", "index.js");

assert.ok(
	fs.existsSync(distIndex),
	"dist/index.js must exist before ESM verification",
);

const indexSource = fs.readFileSync(distIndex, "utf8");

// Every module the package index re-exports at runtime.
const EXPECTED_MODULES = ["protocol", "parse", "port", "catalog"];
for (const name of EXPECTED_MODULES) {
	assert.match(
		indexSource,
		new RegExp(`from\\s*"\\./${name}\\.js"`),
		`dist/index.js should re-export ./${name}.js using an explicit .js specifier`,
	);
}

// No relative specifier may be left without a file extension.
const bare = [
	...indexSource.matchAll(/from\s*["'](\.{1,2}\/[^"']+)["']/g),
]
	.map((m) => m[1])
	.filter((specifier) => path.extname(specifier) === "");
assert.deepEqual(
	bare,
	[],
	"dist/index.js has relative specifiers without a .js extension",
);

console.log("dist ESM specifiers OK");
