import {
	capabilityOf,
	contactlessGroups,
	isContactlessFeatureKind,
	isContactlessGroup,
	isContactlessMetricId,
	metricIdsOf,
	metricInfo,
	toMetricReading,
} from "../index";
import type { ContactlessMetricId, MetricMessage } from "../index";
import {
	CONTACTLESS_FEATURE_TABLE,
	CONTACTLESS_GROUP_TABLE,
	CONTACTLESS_METRIC_TABLE,
} from "../generated-metrics";

const ids = Object.keys(CONTACTLESS_METRIC_TABLE) as ContactlessMetricId[];

describe("the generated metric table", () => {
	it("puts every metric in a known group on that group's sensor", () => {
		expect(ids.length).toBeGreaterThan(0);
		for (const id of ids) {
			const info = metricInfo(id);
			expect(isContactlessGroup(info.group)).toBe(true);
			expect(capabilityOf(info.group)).toBe(info.capability);
			expect(info.group.startsWith(`${info.capability}.`)).toBe(true);
			expect(Number.isInteger(info.version) && info.version >= 1).toBe(true);
		}
	});

	it("carries only sensors a contactless port has", () => {
		const caps = new Set(
			Object.values(CONTACTLESS_GROUP_TABLE).map((g) => g.capability),
		);
		expect([...caps].sort()).toEqual(["camera", "microphone"]);
	});

	it("has ranges with min below max, and labels for every code metric", () => {
		for (const id of ids) {
			const { range, unit, labels } = metricInfo(id);
			if (range) expect(range[0]).toBeLessThan(range[1]);
			if (unit === "code") expect(labels?.length).toBeGreaterThan(0);
		}
	});

	it("keeps only the fields an app may see", () => {
		const allowed = new Set([
			"version",
			"capability",
			"group",
			"unit",
			"range",
			"labels",
			"servedByDefault",
		]);
		for (const entry of Object.values(CONTACTLESS_METRIC_TABLE))
			for (const key of Object.keys(entry)) expect(allowed).toContain(key);
		for (const entry of Object.values(CONTACTLESS_FEATURE_TABLE))
			expect(Object.keys(entry).sort()).toEqual(
				["capability", "group", "kindVersion", "servedByDefault", "shape"],
			);
	});

	it("gives every group at least one metric", () => {
		for (const g of contactlessGroups()) {
			const list = metricIdsOf(g);
			expect(list.length).toBeGreaterThan(0);
			for (const id of list) expect(metricInfo(id).group).toBe(g);
		}
		expect(contactlessGroups("microphone").every((g) => g.startsWith("microphone."))).toBe(true);
	});

	it("answers no for ids, groups and kinds it does not carry", () => {
		expect(isContactlessMetricId("made.up")).toBe(false);
		expect(isContactlessMetricId("toString")).toBe(false);
		expect(isContactlessGroup("camera.made_up")).toBe(false);
		expect(isContactlessFeatureKind("made.up")).toBe(false);
		expect(metricInfo("made.up")).toBeUndefined();
	});
});

const message = (over: Partial<MetricMessage>): MetricMessage => ({
	proto: "elata.contactless/1",
	type: "metric",
	seq: 3,
	tMs: 5000,
	metricId: ids[0],
	metricVersion: 1,
	windowMs: 5000,
	value: 0.5,
	quality: 0.9,
	coverage: 1,
	evidence: { status: "experimental", claimLevel: "no-claim" },
	...over,
});

describe("toMetricReading", () => {
	it("joins a metric message with its catalog entry", () => {
		const id = ids.find((i) => metricInfo(i).range)!;
		const info = metricInfo(id);
		const r = toMetricReading(message({ metricId: id, confidence: 0.7, channel: "left" }));
		expect(r).toMatchObject({
			metricId: id,
			group: info.group,
			unit: info.unit,
			range: info.range,
			value: 0.5,
			quality: 0.9,
			coverage: 1,
			confidence: 0.7,
			channel: "left",
			seq: 3,
			tMs: 5000,
		});
	});

	it("passes a value outside the range through unclamped", () => {
		const id = ids.find((i) => metricInfo(i).range)!;
		const [, max] = metricInfo(id).range!;
		expect(toMetricReading(message({ metricId: id, value: max + 100 }))?.value).toBe(max + 100);
	});

	it("names the code of a code metric, and not a code out of the labels", () => {
		const id = ids.find((i) => metricInfo(i).unit === "code")!;
		const labels = metricInfo(id).labels!;
		expect(toMetricReading(message({ metricId: id, value: 1 }))?.label).toBe(labels[0]);
		expect(toMetricReading(message({ metricId: id, value: labels.length + 1 }))?.label).toBeUndefined();
		expect(toMetricReading(message({ metricId: id, value: null }))?.label).toBeUndefined();
	});

	it("keeps an excluded window's reason", () => {
		const r = toMetricReading(message({ value: null, exclusionReason: "no_face" }));
		expect(r?.value).toBeNull();
		expect(r?.exclusionReason).toBe("no_face");
	});

	it("returns null for an id newer than this kit", () => {
		expect(toMetricReading(message({ metricId: "made.up" }))).toBeNull();
	});
});
