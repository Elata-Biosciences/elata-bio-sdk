import * as path from "node:path";
import * as ts from "typescript";

/**
 * Compiles small app snippets against the kit's types and checks which ones
 * the compiler refuses. Only ids, groups and kinds the host may serve to apps
 * type-check; anything else, including a real id on the wrong sensor's port,
 * is a compile error, so an app cannot ask for it through the typed API.
 */
const dir = __dirname;
const header = `
import { openContactless, metricInfo } from "../index";
import type { ContactlessMetricId, MetricIdsOf } from "../index";
declare const devices: Parameters<typeof openContactless>[0];
`;

const snippets: Record<string, string> = {
	groupOk: `openContactless(devices, { capability: "camera", groups: ["camera.heart"] });`,
	metricOk: `openContactless(devices, { capability: "camera", metrics: ["rppg.pulse_rate_bpm"] });`,
	micGroupOk: `openContactless(devices, { capability: "microphone", groups: ["microphone.voice"] });`,
	typedHandlers: `
		async function f() {
			const s = await openContactless(devices, { capability: "camera", groups: ["camera.heart"] });
			s.onMetric("rppg.pulse_rate_bpm", (r) => { const id: "rppg.pulse_rate_bpm" = r.metricId; const g: "camera.heart" = r.group; void id; void g; });
			s.onGroup("camera.heart", (r) => { const g: "camera.heart" = r.group; void g; });
		}`,
	metricInfoTyped: `const g: "camera.heart" = metricInfo("rppg.pulse_rate_bpm").group; void g;`,
	unknownMetric: `openContactless(devices, { capability: "camera", metrics: ["made.up_metric"] });`,
	unknownGroup: `openContactless(devices, { capability: "camera", groups: ["camera.made_up"] });`,
	notForAppsGroup: `openContactless(devices, { capability: "camera", groups: ["host-diagnostics"] });`,
	wrongPortGroup: `openContactless(devices, { capability: "camera", groups: ["microphone.voice"] });`,
	wrongPortMetric: `openContactless(devices, { capability: "microphone", metrics: ["rppg.pulse_rate_bpm"] });`,
	wrongPortHandler: `
		async function f() {
			const s = await openContactless(devices, { capability: "microphone", groups: ["microphone.voice"] });
			s.onGroup("camera.heart", () => {});
		}`,
	plainString: `declare const id: string; openContactless(devices, { capability: "camera", metrics: [id] });`,
	unknownIdType: `const id: ContactlessMetricId = "made.up_metric"; void id;`,
	groupMembers: `const id: MetricIdsOf<"camera.heart"> = "rppg.pulse_rate_bpm"; void id;`,
	groupMembersWrong: `const id: MetricIdsOf<"microphone.voice"> = "rppg.pulse_rate_bpm"; void id;`,
};

const expectErrors: Record<string, boolean> = {
	groupOk: false,
	metricOk: false,
	micGroupOk: false,
	typedHandlers: false,
	metricInfoTyped: false,
	unknownMetric: true,
	unknownGroup: true,
	notForAppsGroup: true,
	wrongPortGroup: true,
	wrongPortMetric: true,
	wrongPortHandler: true,
	plainString: true,
	unknownIdType: true,
	groupMembers: false,
	groupMembersWrong: true,
};

function compile(): Record<string, readonly ts.Diagnostic[]> {
	const files = new Map(
		Object.entries(snippets).map(([name, body]) => [
			path.join(dir, `__typecheck_${name}.ts`),
			`${header}\n${body}\nexport {};\n`,
		]),
	);
	const options: ts.CompilerOptions = {
		target: ts.ScriptTarget.ES2020,
		module: ts.ModuleKind.ES2020,
		moduleResolution: ts.ModuleResolutionKind.Bundler,
		lib: ["lib.es2020.d.ts", "lib.dom.d.ts"],
		strict: true,
		noEmit: true,
		skipLibCheck: true,
		types: [],
	};
	const host = ts.createCompilerHost(options);
	const read = host.readFile.bind(host);
	const exists = host.fileExists.bind(host);
	const getSource = host.getSourceFile.bind(host);
	host.readFile = (f) => files.get(f) ?? read(f);
	host.fileExists = (f) => files.has(f) || exists(f);
	host.getSourceFile = (f, lang, onError, create) =>
		files.has(f)
			? ts.createSourceFile(f, files.get(f)!, lang)
			: getSource(f, lang, onError, create);
	const program = ts.createProgram([...files.keys()], options, host);
	const out: Record<string, readonly ts.Diagnostic[]> = {};
	for (const [file] of files) {
		const name = path.basename(file, ".ts").replace("__typecheck_", "");
		out[name] = program.getSemanticDiagnostics(program.getSourceFile(file));
	}
	return out;
}

describe("what the types let an app ask for", () => {
	const diagnostics = compile();
	for (const [name, fails] of Object.entries(expectErrors)) {
		it(`${fails ? "refuses" : "accepts"} ${name}`, () => {
			const messages = diagnostics[name].map((d) =>
				ts.flattenDiagnosticMessageText(d.messageText, "\n"),
			);
			if (fails) expect(messages.length).toBeGreaterThan(0);
			else expect(messages).toEqual([]);
		});
	}
});
