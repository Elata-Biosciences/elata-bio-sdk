import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	mkdtempSync,
	mkdirSync,
	rmSync,
	readFileSync,
	existsSync,
	writeFileSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = join(__dirname, "index.mjs");
const scaffolderPackage = JSON.parse(
	readFileSync(join(__dirname, "package.json"), "utf8"),
);
const eegWebVersion = JSON.parse(
	readFileSync(join(__dirname, "..", "eeg-web", "package.json"), "utf8"),
).version;
const eegWebBleVersion = JSON.parse(
	readFileSync(join(__dirname, "..", "eeg-web-ble", "package.json"), "utf8"),
).version;
const rppgWebVersion = JSON.parse(
	readFileSync(join(__dirname, "..", "rppg-web", "package.json"), "utf8"),
).version;
const ppgWebVersion = JSON.parse(
	readFileSync(join(__dirname, "..", "ppg-web", "package.json"), "utf8"),
).version;
const appMetricsVersion = JSON.parse(
	readFileSync(join(__dirname, "..", "app-metrics", "package.json"), "utf8"),
).version;

// Run pnpm through corepack at the repo's pinned version. Scaffolded apps have
// no packageManager field, so a bare `corepack pnpm` would fetch whatever pnpm
// is latest, which older corepack releases can't always launch.
const repoPnpm = JSON.parse(
	readFileSync(join(__dirname, "..", "..", "package.json"), "utf8"),
).packageManager;

function runCli(args, cwd) {
	return spawnSync(process.execPath, [CLI, ...args], {
		cwd,
		encoding: "utf8",
		timeout: 10_000,
	});
}

function runCommand(cmd, args, cwd, timeoutMs = 5 * 60_000) {
	const resolved =
		cmd === "pnpm"
			? process.platform === "win32"
				? {
						cmd: "cmd.exe",
						args: ["/d", "/s", "/c", ["corepack", repoPnpm, ...args].join(" ")],
					}
				: { cmd: "corepack", args: [repoPnpm, ...args] }
			: { cmd, args };

	const result = spawnSync(resolved.cmd, resolved.args, {
		cwd,
		stdio: "inherit",
		timeout: timeoutMs,
	});

	if (result.error) {
		throw result.error;
	}

	assert.strictEqual(
		result.status,
		0,
		`Command failed: ${resolved.cmd} ${resolved.args.join(" ")}`,
	);
}

test("lists templates", () => {
	const result = runCli(["--list-templates"], __dirname);
	assert.strictEqual(result.status, 0, result.stderr);
	assert.match(
		result.stdout,
		new RegExp(`create-elata-demo v${scaffolderPackage.version}`),
	);
	assert.match(result.stdout, /rppg-demo/);
	assert.match(result.stdout, /aliases: rppg/);
	assert.match(result.stdout, /eeg-demo/);
	assert.match(result.stdout, /eeg-ble/);
	assert.match(result.stdout, /aliases: ble, eeg-web-ble-demo/);
	assert.match(result.stdout, /ppg-demo/);
	assert.match(result.stdout, /aliases: ppg, muse-ppg/);
	assert.doesNotMatch(result.stdout, /eeg-web-demo/);
});

test("ships fallback SDK versions that match the repo package versions", () => {
	assert.equal(scaffolderPackage.elataSdkVersions.eegWeb, eegWebVersion);
	assert.equal(scaffolderPackage.elataSdkVersions.eegWebBle, eegWebBleVersion);
	assert.equal(scaffolderPackage.elataSdkVersions.rppgWeb, rppgWebVersion);
	assert.equal(scaffolderPackage.elataSdkVersions.ppgWeb, ppgWebVersion);
	assert.equal(
		scaffolderPackage.elataSdkVersions.appMetrics,
		appMetricsVersion,
	);
});

test("scaffolds the default template", () => {
	const tmp = mkdtempSync(join(tmpdir(), "create-elata-demo-"));
	try {
		const result = runCli(["demo-app"], tmp);
		assert.strictEqual(result.status, 0, `CLI failed:\n${result.stderr}`);
		assert.ok(existsSync(join(tmp, "demo-app", "package.json")));
		assert.ok(existsSync(join(tmp, "demo-app", "README.md")));
		assert.ok(existsSync(join(tmp, "demo-app", "src", "App.tsx")));
		assert.ok(existsSync(join(tmp, "demo-app", "src", "vite-env.d.ts")));
		const pkg = readFileSync(join(tmp, "demo-app", "package.json"), "utf8");
		const app = readFileSync(join(tmp, "demo-app", "src", "App.tsx"), "utf8");
		const viteEnv = readFileSync(
			join(tmp, "demo-app", "src", "vite-env.d.ts"),
			"utf8",
		);
		assert.match(
			pkg,
			new RegExp(`"@elata-biosciences/rppg-web": "${rppgWebVersion}"`),
		);
		assert.match(app, /createRppgSession/);
		assert.match(app, /Technical diagnostics/);
		assert.match(app, /backendMode/);
		assert.match(app, /lastError/);
		assert.match(app, /processorIssues/);
		assert.match(app, /rppg_wasm\.js\?url/);
		assert.match(app, /rppg_wasm_bg\.wasm\?url/);
		assert.match(app, /wasmJsUrl: rppgWasmJsUrl/);
		assert.match(app, /wasmBinaryUrl: rppgWasmBinaryUrl/);
		assert.match(viteEnv, /declare module ["']\*\.js\?url["']/);
		assert.match(viteEnv, /declare module ["']\*\.wasm\?url["']/);
		assert.doesNotMatch(pkg, /postinstall/);
		assert.doesNotMatch(app, /from '\/pkg\/rppg_wasm\.js'/);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("scaffolds correctly from packaged contents without monorepo siblings", () => {
	const tmp = mkdtempSync(join(tmpdir(), "create-elata-demo-packaged-"));
	try {
		const packagedDir = join(tmp, "pkg");
		mkdirSync(packagedDir);
		cpSync(join(__dirname, "index.mjs"), join(packagedDir, "index.mjs"));
		cpSync(join(__dirname, "package.json"), join(packagedDir, "package.json"));
		cpSync(join(__dirname, "templates"), join(packagedDir, "templates"), {
			recursive: true,
		});

		const result = spawnSync(
			process.execPath,
			[join(packagedDir, "index.mjs"), "demo-app"],
			{
				cwd: tmp,
				encoding: "utf8",
				timeout: 10_000,
			},
		);

		assert.strictEqual(result.status, 0, `CLI failed:\n${result.stderr}`);
		const pkg = readFileSync(join(tmp, "demo-app", "package.json"), "utf8");
		assert.match(
			pkg,
			new RegExp(`"@elata-biosciences/rppg-web": "${rppgWebVersion}"`),
		);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("smoke: each published template scaffolds, installs, and builds", () => {
	const templates = ["rppg-demo", "eeg-demo", "eeg-ble"];

	for (const templateName of templates) {
		const tmp = mkdtempSync(join(tmpdir(), "create-elata-demo-smoke-"));
		const appName = `demo-${templateName}`;
		const appDir = join(tmp, appName);

		try {
			const result = runCli([appName, "--template", templateName], tmp);
			assert.strictEqual(
				result.status,
				0,
				`CLI failed for ${templateName}:\n${result.stderr}`,
			);
			assert.ok(existsSync(join(appDir, "package.json")));
			assert.ok(existsSync(join(appDir, "README.md")));

			runCommand("pnpm", ["install"], appDir);
			runCommand("pnpm", ["run", "build"], appDir);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	}
});

test("scaffolds a selected EEG template", () => {
	const tmp = mkdtempSync(join(tmpdir(), "create-elata-demo-"));
	try {
		const result = runCli(["brain-demo", "--template", "eeg-demo"], tmp);
		assert.strictEqual(result.status, 0, `CLI failed:\n${result.stderr}`);
		const pkg = readFileSync(join(tmp, "brain-demo", "package.json"), "utf8");
		assert.match(
			pkg,
			new RegExp(`"@elata-biosciences/eeg-web-ble": "${eegWebBleVersion}"`),
		);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("scaffolds the BLE template with current package versions", () => {
	const tmp = mkdtempSync(join(tmpdir(), "create-elata-demo-"));
	try {
		const result = runCli(["ble-demo", "--template", "eeg-ble"], tmp);
		assert.strictEqual(result.status, 0, `CLI failed:\n${result.stderr}`);
		const pkg = readFileSync(join(tmp, "ble-demo", "package.json"), "utf8");
		assert.match(
			pkg,
			new RegExp(`"@elata-biosciences/eeg-web": "${eegWebVersion}"`),
		);
		assert.match(
			pkg,
			new RegExp(`"@elata-biosciences/eeg-web-ble": "${eegWebBleVersion}"`),
		);
		const readme = readFileSync(join(tmp, "ble-demo", "README.md"), "utf8");
		assert.match(readme, /eeg-ble/);
		assert.match(
			readme,
			/ios-demo\/EegDemoApp\/Bluetooth\/MuseBluetoothManager\.swift/,
		);
		assert.match(readme, /android-demo\/app\/src\/main\/AndroidManifest\.xml/);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("scaffolds the PPG template with current package versions", () => {
	const tmp = mkdtempSync(join(tmpdir(), "create-elata-demo-"));
	try {
		const result = runCli(["ppg-starter", "--template", "ppg-demo"], tmp);
		assert.strictEqual(result.status, 0, `CLI failed:\n${result.stderr}`);
		const pkg = readFileSync(join(tmp, "ppg-starter", "package.json"), "utf8");
		assert.match(
			pkg,
			new RegExp(`"@elata-biosciences/ppg-web": "${ppgWebVersion}"`),
		);
		assert.match(
			pkg,
			new RegExp(`"@elata-biosciences/eeg-web": "${eegWebVersion}"`),
		);
		assert.match(
			pkg,
			new RegExp(`"@elata-biosciences/eeg-web-ble": "${eegWebBleVersion}"`),
		);
		assert.match(
			pkg,
			new RegExp(`"@elata-biosciences/rppg-web": "${rppgWebVersion}"`),
		);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("warns when scaffolding inside a parent pnpm workspace", () => {
	const tmp = mkdtempSync(join(tmpdir(), "create-elata-demo-workspace-"));
	try {
		const workspaceDir = join(tmp, "workspace");
		mkdirSync(workspaceDir);
		writeFileSync(
			join(workspaceDir, "pnpm-workspace.yaml"),
			'packages:\n  - "packages/*"\n',
		);

		const result = runCli(["nested-demo"], workspaceDir);
		assert.strictEqual(result.status, 0, `CLI failed:\n${result.stderr}`);
		assert.match(result.stdout, /inside an existing pnpm workspace/);
		assert.match(result.stdout, /--ignore-workspace install/);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("accepts a short template alias", () => {
	const tmp = mkdtempSync(join(tmpdir(), "create-elata-demo-"));
	try {
		const result = runCli(["brain-demo", "--template", "eeg"], tmp);
		assert.strictEqual(result.status, 0, `CLI failed:\n${result.stderr}`);
		const pkg = readFileSync(join(tmp, "brain-demo", "package.json"), "utf8");
		assert.match(
			pkg,
			new RegExp(`"@elata-biosciences/eeg-web-ble": "${eegWebBleVersion}"`),
		);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("accepts the BLE short alias", () => {
	const tmp = mkdtempSync(join(tmpdir(), "create-elata-demo-"));
	try {
		const result = runCli(["ble-short-demo", "--template", "ble"], tmp);
		assert.strictEqual(result.status, 0, `CLI failed:\n${result.stderr}`);
		const readme = readFileSync(
			join(tmp, "ble-short-demo", "README.md"),
			"utf8",
		);
		assert.match(readme, /eeg-ble/);
		const app = readFileSync(
			join(tmp, "ble-short-demo", "src", "App.tsx"),
			"utf8",
		);
		assert.match(app, /iOS native BLE reference/);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("accepts the PPG short alias", () => {
	const tmp = mkdtempSync(join(tmpdir(), "create-elata-demo-"));
	try {
		const result = runCli(["pulse-demo", "--template", "ppg"], tmp);
		assert.strictEqual(result.status, 0, `CLI failed:\n${result.stderr}`);
		const readme = readFileSync(join(tmp, "pulse-demo", "README.md"), "utf8");
		assert.match(readme, /Muse PPG/);
		const app = readFileSync(join(tmp, "pulse-demo", "src", "App.tsx"), "utf8");
		assert.match(app, /createMusePpgSession/);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("ppg-demo vite config excludes SDK packages from dep optimization", () => {
	const tmp = mkdtempSync(join(tmpdir(), "create-elata-demo-"));
	try {
		const result = runCli(["pulse-demo", "--template", "ppg-demo"], tmp);
		assert.strictEqual(result.status, 0, result.stderr);
		const viteConfig = readFileSync(
			join(tmp, "pulse-demo", "vite.config.ts"),
			"utf8",
		);
		assert.match(viteConfig, /optimizeDeps/);
		assert.match(viteConfig, /@elata-biosciences\/ppg-web/);
		assert.match(viteConfig, /@elata-biosciences\/eeg-web/);
		assert.match(viteConfig, /@elata-biosciences\/eeg-web-ble/);
		assert.match(viteConfig, /@elata-biosciences\/rppg-web/);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("rppg-demo vite config excludes package from dep optimization", () => {
	const tmp = mkdtempSync(join(tmpdir(), "create-elata-demo-"));
	try {
		const result = runCli(["my-demo", "--template", "rppg-demo"], tmp);
		assert.strictEqual(result.status, 0, result.stderr);
		const viteConfig = readFileSync(
			join(tmp, "my-demo", "vite.config.ts"),
			"utf8",
		);
		assert.match(viteConfig, /optimizeDeps/);
		assert.match(viteConfig, /@elata-biosciences\/rppg-web/);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("eeg-demo vite config excludes packages from dep optimization", () => {
	const tmp = mkdtempSync(join(tmpdir(), "create-elata-demo-"));
	try {
		const result = runCli(["my-demo", "--template", "eeg-demo"], tmp);
		assert.strictEqual(result.status, 0, result.stderr);
		const viteConfig = readFileSync(
			join(tmp, "my-demo", "vite.config.ts"),
			"utf8",
		);
		assert.match(viteConfig, /optimizeDeps/);
		assert.match(viteConfig, /@elata-biosciences\/eeg-web[^-]/);
		assert.match(viteConfig, /@elata-biosciences\/eeg-web-ble/);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("rppg template uses Vite URL assets instead of public pkg imports", () => {
	const tmp = mkdtempSync(join(tmpdir(), "create-elata-demo-"));
	try {
		const result = runCli(["pulse-demo", "--template", "rppg-web-demo"], tmp);
		assert.strictEqual(result.status, 0, `CLI failed:\n${result.stderr}`);

		const appDir = join(tmp, "pulse-demo");
		const pkg = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
		const app = readFileSync(join(appDir, "src", "App.tsx"), "utf8");
		const viteEnv = readFileSync(join(appDir, "src", "vite-env.d.ts"), "utf8");

		assert.equal(pkg.scripts.postinstall, undefined);
		assert.ok(!existsSync(join(appDir, "sync-rppg-wasm-assets.mjs")));
		assert.match(app, /@elata-biosciences\/rppg-web\/pkg\/rppg_wasm\.js\?url/);
		assert.match(
			app,
			/@elata-biosciences\/rppg-web\/pkg\/rppg_wasm_bg\.wasm\?url/,
		);
		assert.match(app, /wasmJsUrl: rppgWasmJsUrl/);
		assert.match(app, /wasmBinaryUrl: rppgWasmBinaryUrl/);
		assert.match(viteEnv, /reference types="vite\/client"/);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});

test("templates target ES2022 instead of vite-plugin-top-level-await", () => {
	for (const templateName of [
		"rppg-demo",
		"eeg-demo",
		"eeg-ble",
		"ppg-demo",
		"pulse-game",
	]) {
		const templateDir = join(__dirname, "templates", templateName);
		const viteConfig = readFileSync(
			join(templateDir, "vite.config.ts"),
			"utf8",
		);
		const templatePackage = JSON.parse(
			readFileSync(join(templateDir, "package.json"), "utf8"),
		);
		assert.match(viteConfig, /target: "es2022"/, templateName);
		assert.doesNotMatch(viteConfig, /top-level-await/, templateName);
		assert.equal(
			templatePackage.devDependencies?.["vite-plugin-top-level-await"],
			undefined,
			templateName,
		);
	}
});

test("fails on unknown template", () => {
	const tmp = mkdtempSync(join(tmpdir(), "create-elata-demo-"));
	try {
		const result = runCli(["bad-demo", "--template", "missing-template"], tmp);
		assert.notStrictEqual(result.status, 0);
		assert.match(result.stderr, /unknown template/);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
});
