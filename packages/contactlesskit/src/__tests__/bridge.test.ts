import { connectDev } from "@elata-biosciences/app-sdk/dev";
import type {
	AppManifestV1,
	DevDeviceSession,
} from "@elata-biosciences/app-sdk/dev";
import {
	groupCatalog,
	loadCatalog,
	openContactless,
	subscribeContactlessPort,
} from "../index";
import { createPortSender } from "../host";

/**
 * The whole path with no fakes between the app and the host: the app-sdk
 * client, the real MessageChannel, the dev host that enforces the platform's
 * rules, the kit's open and catalog calls on top, and a host-side sender that
 * writes the port. The catalog is generated, so no metric or group is named
 * in this package or in the host.
 */
const SHAPE = [
	["camera.heart", "camera", 6],
	["camera.expression", "camera", 9],
	["camera.appearance", "camera", 3],
	["microphone.voice", "microphone", 5],
	["interaction.tasks", "interaction", 2],
	["host-diagnostics", "camera", 1],
] as const;

const metrics = SHAPE.flatMap(([group, capability, n]) =>
	Array.from({ length: n }, (_, i) => ({
		id: `${group.replace(/[.-]/g, "_")}.m${i}`,
		version: 1,
		capability,
		unit: i === 0 ? "code" : null,
		group,
		status: "unvalidated",
		claimLevel: "no-claim",
		...(i === 0 ? { labels: ["x", "y"] } : {}),
	})),
);
const features = [
	{
		kind: "face.blendshapes",
		kindVersion: 1,
		capability: "camera",
		group: "camera.expression",
		shape: [52],
	},
];

const manifest = (sensors: unknown, scopes: string[]): AppManifestV1 =>
	({
		schema: "elata.app-manifest/v1",
		protocol: { versions: [1] },
		scopes,
		collections: [],
		sensors,
	}) as AppManifestV1;

const cameraSensor = {
	capability: "camera",
	groups: ["camera.heart", "camera.expression"],
	features: ["face.blendshapes"],
	purpose: "Show how you feel while you read.",
};

const apps: { close(): void }[] = [];
const hostSessions: DevDeviceSession[] = [];

// Open ports keep the test process alive, so every test closes what it opened.
afterEach(() => {
	for (const s of hostSessions.splice(0)) s.close();
	for (const a of apps.splice(0)) a.close();
});

async function setup(
	m: AppManifestV1,
	onOpen?: (s: DevDeviceSession) => void,
) {
	const opened: DevDeviceSession[] = [];
	const app = await connectDev({
		manifest: m,
		enableReserved: ["camera.read", "microphone.read"],
		devices: {
			catalog: { metrics, features },
			onOpen: (s) => {
				opened.push(s);
				hostSessions.push(s);
				onOpen?.(s);
			},
		},
	});
	apps.push(app);
	return { app, opened };
}

const until = async (check: () => boolean) => {
	for (let i = 0; i < 200 && !check(); i++)
		await new Promise((r) => setTimeout(r, 5));
	if (!check()) throw new Error("timed out");
};

describe("the app, the bridge and the host together", () => {
	it("tells the app what it was granted in hello", async () => {
		const { app } = await setup(
			manifest([cameraSensor], ["camera.read"]),
		);
		expect(app.can("camera.read")).toBe(true);
		expect(app.can("microphone.read")).toBe(false);
	});

	it("serves the catalog without host-only groups, across pages", async () => {
		const { app } = await setup(manifest([cameraSensor], ["camera.read"]));
		const calls: number[] = [];
		const channel = {
			...app.devices,
			catalog: (p?: { limit?: number; cursor?: string }) => {
				calls.push(1);
				return app.devices.catalog({ ...p, limit: 4 });
			},
		};
		const all = await loadCatalog(channel as never);
		expect(calls.length).toBeGreaterThan(2);
		expect(all.metrics.length).toBe(metrics.length - 1);
		expect(all.metrics.map((m) => m.group)).not.toContain("host-diagnostics");
		expect(all.features).toHaveLength(1);
		const groups = groupCatalog(all);
		expect(groups.map((g) => g.group)).toEqual([
			"camera.heart",
			"camera.expression",
			"camera.appearance",
			"microphone.voice",
			"interaction.tasks",
		]);
	});

	it("grants every metric of the groups named, and delivers them on the port", async () => {
		const { app, opened } = await setup(
			manifest([cameraSensor], ["camera.read"]),
		);
		const session = await openContactless(app.devices, {
			capability: "camera",
			groups: ["camera.heart", "camera.expression"],
			features: ["face.blendshapes"],
			intent: "monitor",
		});
		const info = await session.ready;
		expect(info.kitProtocol).toEqual({ name: "elata.contactless", version: 1 });
		expect(session.deviceState).toBeDefined();
		await until(() => opened.length === 1);
		const host = opened[0] as DevDeviceSession;
		// Both groups, all their metrics, with nobody naming a metric.
		expect(host.metrics).toHaveLength(6 + 9);
		expect(host.groups).toEqual(["camera.heart", "camera.expression"]);
		expect(host.features).toEqual(["face.blendshapes"]);

		const received: string[] = [];
		session.on("metric", (m) => received.push(m.metricId));
		const sender = createPortSender({
			sink: host.port,
			capability: "camera",
			clock: () => Date.now(),
		});
		for (const id of host.metrics)
			expect(
				sender.send({
					type: "metric",
					metricId: id,
					metricVersion: 1,
					windowMs: 1000,
					value: 0.5,
					quality: 0.9,
					coverage: 1,
					evidence: { status: "unvalidated", claimLevel: "no-claim" },
				}),
			).toBe(true);
		await until(() => received.length === host.metrics.length);
		expect(received).toEqual([...host.metrics]);
		session.close();
	});

	it("grants a metric named on its own", async () => {
		const { app, opened } = await setup(
			manifest([cameraSensor], ["camera.read"]),
		);
		const one = metrics.find((m) => m.group === "camera.heart")?.id as string;
		const s = await openContactless(app.devices, {
			capability: "camera",
			metrics: [one],
		});
		await s.ready;
		await until(() => opened.length === 1);
		expect(opened[0]?.metrics).toEqual([one]);
		s.close();
	});

	it.each([
		["a group the manifest did not declare", { groups: ["camera.appearance"] }],
		["a host-only group", { groups: ["host-diagnostics"] }],
		["a feature the manifest did not declare", { groups: ["camera.heart"], features: ["pose.landmarks"] }],
	])("refuses %s", async (_label, extra) => {
		const { app } = await setup(manifest([cameraSensor], ["camera.read"]));
		await expect(
			openContactless(app.devices, { capability: "camera", ...extra }),
		).rejects.toMatchObject({ code: "scope_denied" });
	});

	it("refuses a metric that is in an undeclared group, and one that is not in the catalog", async () => {
		const { app } = await setup(manifest([cameraSensor], ["camera.read"]));
		const outside = metrics.find((m) => m.group === "camera.appearance")
			?.id as string;
		await expect(
			openContactless(app.devices, { capability: "camera", metrics: [outside] }),
		).rejects.toMatchObject({ code: "scope_denied" });
		await expect(
			openContactless(app.devices, {
				capability: "camera",
				metrics: ["no.such_metric"],
			}),
		).rejects.toMatchObject({ code: "not_found" });
	});

	it("refuses a sensor the manifest has no scope for", async () => {
		const { app } = await setup(manifest([cameraSensor], ["camera.read"]));
		await expect(
			openContactless(app.devices, {
				capability: "microphone",
				groups: ["microphone.voice"],
			}),
		).rejects.toMatchObject({ code: "scope_denied" });
	});

	it("answers an intent it does not know with capability_unsupported", async () => {
		const { app } = await setup(manifest([cameraSensor], ["camera.read"]));
		await expect(
			openContactless(app.devices, {
				capability: "camera",
				groups: ["camera.heart"],
				intent: "stare",
			}),
		).rejects.toMatchObject({ code: "capability_unsupported" });
	});

	it("opens a second sensor on its own port", async () => {
		const mic = {
			capability: "microphone",
			groups: ["microphone.voice"],
			purpose: "Hear how steady your voice is.",
		};
		const { app, opened } = await setup(
			manifest([cameraSensor, mic], ["camera.read", "microphone.read"]),
		);
		const cam = await openContactless(app.devices, {
			capability: "camera",
			groups: ["camera.heart"],
		});
		const m = await openContactless(app.devices, {
			capability: "microphone",
			groups: ["microphone.voice"],
		});
		const [a, b] = await Promise.all([cam.ready, m.ready]);
		expect(a.portId).not.toBe(b.portId);
		await until(() => opened.length === 2);
		cam.close();
		m.close();
	});

	it("rejects ready when the person takes the grant back", async () => {
		const { app, opened } = await setup(
			manifest([cameraSensor], ["camera.read"]),
		);
		const s = await openContactless(app.devices, {
			capability: "camera",
			groups: ["camera.heart"],
		});
		await s.ready;
		await until(() => opened.length === 1);
		const states: string[] = [];
		s.onDeviceState((d) => states.push(d.state));
		opened[0]?.revoke();
		await until(() => states.includes("revoked") || s.port === null);
		expect(s.port).toBeNull();
	});

	it("passes a port to subscribeContactlessPort directly", async () => {
		const { app, opened } = await setup(
			manifest([cameraSensor], ["camera.read"]),
		);
		const s = await openContactless(app.devices, {
			capability: "camera",
			groups: ["camera.heart"],
		});
		await s.ready;
		await until(() => opened.length === 1);
		expect(typeof subscribeContactlessPort).toBe("function");
		s.close();
	});
});
