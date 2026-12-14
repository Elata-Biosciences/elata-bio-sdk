#!/usr/bin/env node
// Enforces the one-way internal layering of @elata-biosciences/app-sdk:
//
//   protocol -> sessions, analytics -> storage, score -> main API -> dev
//
// A source file may import only from its own layer or from a strictly lower
// one. Layers of equal rank (sessions/analytics, storage/score) stay
// independent of each other. The layer is the first directory under src/;
// files directly in src/ (and in src/main/) are the main API.

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export const LAYERS = Object.freeze({
	protocol: 0,
	sessions: 1,
	analytics: 1,
	storage: 2,
	score: 2,
	main: 3,
	dev: 4,
});

const SELF = "@elata-biosciences/app-sdk";
const SOURCE_EXT = /\.(ts|tsx|mts|cts|js|mjs)$/;
const TEST_FILE = /(\.test\.[a-z]+$)|(^|\/)__tests__\//;
const SPECIFIER =
	/(?:\bimport\s*\(\s*|\b(?:import|export)\b[^'"`;]*?\bfrom\s*|\bimport\s+)["']([^"']+)["']/g;

function layerOfPath(relPath) {
	const parts = relPath.split("/");
	if (parts.length === 1) return "main";
	return parts[0];
}

function listSources(dir, base = dir, out = []) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const abs = path.join(dir, entry.name);
		if (entry.isDirectory()) listSources(abs, base, out);
		else if (SOURCE_EXT.test(entry.name))
			out.push(path.relative(base, abs).replaceAll("\\", "/"));
	}
	return out;
}

function targetLayer(fromRel, specifier) {
	if (specifier === SELF) return "main";
	if (specifier.startsWith(`${SELF}/`)) {
		return specifier.slice(SELF.length + 1).split("/")[0];
	}
	if (!specifier.startsWith(".")) return null;
	const resolved = path.posix.normalize(
		path.posix.join(path.posix.dirname(fromRel), specifier),
	);
	if (resolved === "." || resolved.startsWith("..")) {
		return resolved === "." ? "main" : null;
	}
	const parts = resolved.split("/");
	// "./protocol" and "./protocol/index" both resolve into the protocol layer;
	// "./index" or "./client" at the root is the main API.
	if (parts.length === 1) return parts[0] in LAYERS ? parts[0] : "main";
	return parts[0];
}

export function checkLayers(srcDir) {
	const violations = [];
	for (const rel of listSources(srcDir)) {
		if (TEST_FILE.test(rel)) continue;
		const from = layerOfPath(rel);
		if (!(from in LAYERS)) {
			violations.push(
				`${rel}: directory "${from}" is not in a known layer (${Object.keys(LAYERS).join(", ")})`,
			);
			continue;
		}
		const text = fs.readFileSync(path.join(srcDir, rel), "utf8");
		for (const match of text.matchAll(SPECIFIER)) {
			const to = targetLayer(rel, match[1]);
			if (to === null || to === from) continue;
			if (!(to in LAYERS)) {
				violations.push(
					`${rel}: imports "${match[1]}", which is not in a known layer`,
				);
			} else if (LAYERS[to] >= LAYERS[from]) {
				violations.push(
					`${rel}: layer "${from}" may not import "${match[1]}" (layer "${to}")`,
				);
			}
		}
	}
	return violations;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const srcDir = path.resolve(process.argv[2] ?? "src");
	const violations = checkLayers(srcDir);
	if (violations.length > 0) {
		console.error("app-sdk layering violations:");
		for (const v of violations) console.error(`  ${v}`);
		process.exit(1);
	}
	console.log("app-sdk layering OK");
}
