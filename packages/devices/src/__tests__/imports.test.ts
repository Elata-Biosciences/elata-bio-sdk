import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(__dirname, "..");
const files = readdirSync(SRC).filter((f) => f.endsWith(".ts"));

/** app-sdk, only for its types. */
const APP_SDK = /^@elata-biosciences\/app-sdk(\/protocol)?$/;
/** The port core shared with ContactlessKit. */
const CORE = "@elata-biosciences/contactlesskit/core";

const code = (file: string) =>
	readFileSync(join(SRC, file), "utf8")
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/\/\/.*$/gm, "");

describe("the devices client stays a thin client", () => {
	it("finds the source files", () => {
		expect(files.length).toBeGreaterThan(0);
	});

	it.each(files)("%s imports only this package, the shared core and app-sdk types", (file) => {
		const text = readFileSync(join(SRC, file), "utf8");
		const statements = [
			...text.matchAll(/(?:import|export)\s[^;]*?from\s*["']([^"']+)["']/g),
		];
		for (const m of statements) {
			const s = m[1];
			expect(s.startsWith("./") || s === CORE || APP_SDK.test(s)).toBe(true);
			if (APP_SDK.test(s)) expect(m[0]).toMatch(/^import\s+type\s/);
		}
		expect(text).not.toMatch(/import\s*\(/);
		expect(text).not.toMatch(/require\(/);
	});

	it.each(files)("%s touches no Bluetooth, camera or DOM API", (file) => {
		const text = code(file).toLowerCase();
		for (const banned of [
			"navigator",
			"bluetooth",
			"requestdevice",
			"getdevices",
			"gatt",
			"getusermedia",
			"document.",
			"window.",
			"audiocontext",
		]) {
			expect(text).not.toContain(banned);
		}
	});
});
