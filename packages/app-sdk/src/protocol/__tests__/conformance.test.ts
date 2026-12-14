import { PROTOCOL_CONFORMANCE_CASES, runProtocolConformance } from "../index";
import { createReferenceTarget } from "./referenceHost";
import type { Faults } from "./referenceHost";

describe("protocol conformance suite", () => {
	it("has unique case ids", () => {
		const ids = PROTOCOL_CONFORMANCE_CASES.map((c) => c.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it("passes a host that follows the contract", async () => {
		const report = await runProtocolConformance(createReferenceTarget());
		expect(report.failed).toEqual([]);
		expect(report.passed.length).toBe(PROTOCOL_CONFORMANCE_CASES.length);
	});

	it("passes over a real MessageChannel, where every frame is structured-cloned", async () => {
		const host = createReferenceTarget();
		const report = await runProtocolConformance({
			async connect(app) {
				const inner = await host.connect(app);
				const channel = new MessageChannel();
				channel.port1.onmessage = (event) => inner.send(event.data);
				inner.receive((frame) => channel.port1.postMessage(frame));
				return {
					send: (frame) => channel.port2.postMessage(frame),
					receive(listener) {
						channel.port2.onmessage = (event) => listener(event.data);
					},
					close() {
						inner.close();
						channel.port1.close();
						channel.port2.close();
					},
				};
			},
		});
		expect(report.failed).toEqual([]);
	});

	it("passes whatever sync state the host reports", async () => {
		for (const sync of [
			{ state: "unavailable" },
			{ state: "on" },
			{ state: "locked" },
		] as const) {
			const report = await runProtocolConformance(
				createReferenceTarget({}, sync),
			);
			expect(report.failed).toEqual([]);
		}
	});

	// Each broken host must fail at least the named case. This is the proof
	// that the suite catches the rule it claims to check.
	const broken: Array<[keyof Faults, string]> = [
		["skipReadyCheck", "handshake.not_ready_before_hello"],
		["skipScopeCheck", "records.undeclared_collection_denied"],
		["skipScopeCheck", "records.scope_required"],
		["skipClassCheck", "records.class_must_match_declaration"],
		["duplicatePuts", "records.put_is_idempotent"],
		["shareAcrossApps", "records.apps_are_isolated"],
		["skipSizeLimit", "records.size_limit"],
		["strictDelete", "records.delete_is_idempotent"],
		["brokenCursor", "records.list_pages_cover_everything_once"],
		["wideClear", "records.clear_touches_one_collection"],
		["wrongIds", "frames.response_echoes_request_id"],
		["dieOnGarbage", "frames.unanswerable_frames_are_dropped"],
		["skipPublicCheck", "records.public_refuses_health_data"],
		["leakIdentity", "identity.never_exposed"],
		["skipReportCheck", "observations.undeclared_metric_denied"],
		["forgeReportSource", "observations.labeled_by_the_host"],
	];

	it.each(broken)("catches a host with %s", async (fault, caseId) => {
		const report = await runProtocolConformance(
			createReferenceTarget({ [fault]: true }),
			{ timeoutMs: 200 },
		);
		expect(report.failed.map((f) => f.id)).toContain(caseId);
	});

	it("runs a chosen subset", async () => {
		const report = await runProtocolConformance(createReferenceTarget(), {
			only: ["handshake.negotiates_highest_shared_version"],
		});
		expect(report.passed).toEqual([
			"handshake.negotiates_highest_shared_version",
		]);
	});
});
