import { connect } from "../../index";
import { SENSOR_SCOPES } from "../../protocol/index";
import type { AppManifestV1 } from "../../protocol/index";
import { connectDev } from "../index";

const manifest: AppManifestV1 = {
	schema: "elata.app-manifest/v1",
	protocol: { versions: [1] },
	scopes: ["camera.read"],
	collections: [],
	sensors: [
		{
			capability: "camera",
			groups: ["camera.heart"],
			purpose: "Show your heart rate.",
		},
	],
};

const catalog = {
	metrics: Array.from({ length: 5 }, (_, i) => ({
		id: `camera.m${i}`,
		version: 1,
		capability: "camera",
		unit: null,
		group: i < 4 ? "camera.heart" : "host-diagnostics",
	})),
	features: [],
};

describe("app.catalog.list", () => {
	it("pages the served catalog and hides host-only groups, like app.devices.catalog", async () => {
		const app = await connectDev({
			manifest,
			enableReserved: SENSOR_SCOPES,
			devices: { catalog },
		});
		try {
			const ids: string[] = [];
			let cursor: string | undefined;
			do {
				const page = await app.catalog.list({
					limit: 3,
					...(cursor ? { cursor } : {}),
				});
				ids.push(...page.metrics.map((m) => m.id));
				cursor = page.nextCursor;
			} while (cursor);
			expect(ids).toEqual(["camera.m0", "camera.m1", "camera.m2", "camera.m3"]);
			await expect(app.catalog.list({ limit: 4 })).resolves.toEqual(
				await app.devices.catalog({ limit: 4 }),
			);
		} finally {
			app.close();
		}
	});

	it("rejects a cursor the host did not issue", async () => {
		const app = await connectDev({
			manifest,
			enableReserved: SENSOR_SCOPES,
			devices: { catalog },
		});
		try {
			await expect(app.catalog.list({ cursor: "9999" })).rejects.toBeDefined();
		} finally {
			app.close();
		}
	});

	it("rejects with capability_unsupported when the host simulates no sensors", async () => {
		const app = await connectDev({ manifest, enableReserved: SENSOR_SCOPES });
		try {
			await expect(app.catalog.list()).rejects.toMatchObject({
				code: "capability_unsupported",
			});
		} finally {
			app.close();
		}
	});

	it("rejects with capability_unsupported outside the platform", async () => {
		const app = await connect({ framed: false, standalone: "memory" });
		await expect(app.catalog.list()).rejects.toMatchObject({
			code: "capability_unsupported",
		});
	});
});
