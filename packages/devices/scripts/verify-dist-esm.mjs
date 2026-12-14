#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const packageRoot = process.cwd();
const distIndex = path.join(packageRoot, "dist", "index.js");

assert.ok(
	fs.existsSync(distIndex),
	"dist/index.js must exist before ESM verification",
);

const indexSource = fs.readFileSync(distIndex, "utf8");

// Every module the package index re-exports at runtime.
const EXPECTED_MODULES = ["protocol", "parse", "port", "client", "errors"];
for (const name of EXPECTED_MODULES) {
	assert.match(
		indexSource,
		new RegExp(`from\\s*"\\./${name}\\.js"`),
		`dist/index.js should re-export ./${name}.js using an explicit .js specifier`,
	);
}

// No relative specifier may be left without a file extension.
const bare = [...indexSource.matchAll(/from\s*["'](\.{1,2}\/[^"']+)["']/g)]
	.map((m) => m[1])
	.filter((specifier) => path.extname(specifier) === "");
assert.deepEqual(
	bare,
	[],
	"dist/index.js has relative specifiers without a .js extension",
);

// Every subpath export points at built files and loads as Node ESM.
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

console.log("dist ESM specifiers OK");
