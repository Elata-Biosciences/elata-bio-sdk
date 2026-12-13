import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(__dirname, "..");
const files = readdirSync(SRC).filter((f) => f.endsWith(".ts"));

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
			expect(s.startsWith("./")).toBe(true);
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
