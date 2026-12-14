import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(__dirname, "..");
const HOST = join(SRC, "host");
// The client entry and the shared core it is built on (`./core`).
const files = [
	...readdirSync(SRC).filter((f) => f.endsWith(".ts")),
	...readdirSync(join(SRC, "core"))
		.filter((f) => f.endsWith(".ts"))
		.map((f) => `core/${f}`),
];
const hostFiles = readdirSync(HOST).filter((f) => f.endsWith(".ts"));

/** The one package this client may import, and only its types. */
const APP_SDK_TYPES = /^@elata-biosciences\/app-sdk(\/protocol)?$/;

describe("client entry stays self-contained", () => {
	it("finds the source files", () => {
		expect(files.length).toBeGreaterThan(0);
	});

	it.each(files)("%s imports only from this package", (file) => {
		const text = readFileSync(join(SRC, file), "utf8");
		const specifiers = [
			...text.matchAll(/(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']/g),
			...text.matchAll(/import\s*\(\s*["']([^"']+)["']\s*\)/g),
			...text.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g),
		].map((m) => m[1]);
		for (const s of specifiers) {
			expect(s.startsWith("./") || APP_SDK_TYPES.test(s)).toBe(true);
		}
	});

	it.each(files)("%s takes only types from app-sdk", (file) => {
		const text = readFileSync(join(SRC, file), "utf8");
		const statements = [
			...text.matchAll(/(?:import|export)\s[^;]*?from\s*["']([^"']+)["']/g),
		];
		for (const m of statements) {
			if (!APP_SDK_TYPES.test(m[1])) continue;
			expect(m[0]).toMatch(/^import\s+type\s/);
		}
	});

	it.each(files)("%s touches no camera, DOM or Bluetooth API", (file) => {
		const code = readFileSync(join(SRC, file), "utf8")
			.replace(/\/\*[\s\S]*?\*\//g, "")
			.replace(/\/\/.*$/gm, "");
		for (const banned of [
			"getUserMedia",
			"navigator",
			"document.",
			"window.",
			"bluetooth",
			"ImageData",
			"HTMLVideoElement",
			"AudioContext",
		]) {
			expect(code.toLowerCase()).not.toContain(banned.toLowerCase());
		}
	});
});

describe("host entry", () => {
	it("finds the source files", () => {
		expect(hostFiles.length).toBeGreaterThan(0);
	});

	it.each(hostFiles)("%s imports only this package's own files", (file) => {
		const text = readFileSync(join(HOST, file), "utf8");
		const specifiers = [
			...text.matchAll(/(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']/g),
		].map((m) => m[1]);
		for (const s of specifiers) {
			expect(s.startsWith("./") || s.startsWith("../")).toBe(true);
		}
	});

	it.each(hostFiles)("%s opens no camera, microphone or Bluetooth device", (file) => {
		const code = readFileSync(join(HOST, file), "utf8")
			.replace(/\/\*[\s\S]*?\*\//g, "")
			.replace(/\/\/.*$/gm, "");
		for (const banned of [
			"getUserMedia",
			"navigator",
			"bluetooth",
			"ImageData",
			"HTMLVideoElement",
			"AudioContext",
		]) {
			expect(code.toLowerCase()).not.toContain(banned.toLowerCase());
		}
	});
});
