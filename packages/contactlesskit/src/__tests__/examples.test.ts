import { readdirSync } from "node:fs";
import * as path from "node:path";
import { connectDev } from "@elata-biosciences/app-sdk/dev";
import type { AppManifestV1, ElataApp } from "@elata-biosciences/app-sdk/dev";
import * as ts from "typescript";
import { contactlessGroups } from "../index";
import { mockContactless } from "../mock";

/**
 * The README's per-group examples: one per grant group, each compiles against
 * the kit's types, and each runs against the mock host and shows values.
 */
const dir = path.join(__dirname, "..", "..", "examples");
const files = readdirSync(dir)
	.filter((f) => f.endsWith(".ts"))
	.sort();

type Example = {
	sensors: { capability: string; groups: string[]; purpose: string }[];
	start(
		app: ElataApp,
		show: (name: string, value: unknown, unit: string | null) => void,
	): Promise<{ close(): void }>;
};

const closers: { close(): void }[] = [];
afterEach(() => {
	for (const c of closers.splice(0)) c.close();
});

describe("the per-group examples", () => {
	it("cover every grant group, one file each", () => {
		const groups = files.map((f) => {
			const ex = require(path.join(dir, f)) as Example;
			return ex.sensors[0].groups[0];
		});
		expect(groups.sort()).toEqual(contactlessGroups());
		for (const f of files)
			expect(f).toBe(
				`${(require(path.join(dir, f)) as Example).sensors[0].groups[0].replace(/[._]/g, "-")}.ts`,
			);
	});

	it("compile against the kit's types", () => {
		const options: ts.CompilerOptions = {
			target: ts.ScriptTarget.ES2020,
			module: ts.ModuleKind.ES2020,
			moduleResolution: ts.ModuleResolutionKind.Bundler,
			lib: ["lib.es2020.d.ts", "lib.dom.d.ts"],
			strict: true,
			noEmit: true,
			skipLibCheck: true,
			types: [],
			baseUrl: path.join(__dirname, "..", ".."),
			paths: {
				"@elata-biosciences/contactlesskit": ["src/index.ts"],
				"@elata-biosciences/app-sdk": ["../app-sdk/src/index.ts"],
				"@elata-biosciences/app-sdk/*": ["../app-sdk/src/*/index.ts"],
			},
		};
		const program = ts.createProgram(
			files.map((f) => path.join(dir, f)),
			options,
		);
		const messages = files.flatMap((f) =>
			program
				.getSemanticDiagnostics(program.getSourceFile(path.join(dir, f)))
				.map((d) => `${f}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`),
		);
		expect(messages).toEqual([]);
	});

	for (const f of files) {
		it(`runs ${f} on the mock host`, async () => {
			const ex = require(path.join(dir, f)) as Example;
			const mock = mockContactless({ autoplay: false });
			closers.push({ close: () => mock.stop() });
			const manifest = {
				schema: "elata.app-manifest/v1",
				protocol: { versions: [1] },
				scopes: ex.sensors.map((s) => `${s.capability}.read`),
				collections: [],
				sensors: ex.sensors,
			} as unknown as AppManifestV1;
			const app = await connectDev({
				manifest,
				enableReserved: ["camera.read", "microphone.read"],
				devices: mock.devices,
			});
			closers.push(app);
			const shown: string[] = [];
			const session = await ex.start(app, (name) => shown.push(name));
			closers.unshift(session);
			mock.tick();
			for (let i = 0; i < 200 && shown.length === 0; i++)
				await new Promise((r) => setTimeout(r, 5));
			expect(shown.length).toBeGreaterThan(0);
		});
	}
});
