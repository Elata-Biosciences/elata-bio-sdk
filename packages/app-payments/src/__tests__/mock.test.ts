import {
	getBalance,
	getCatalog,
	getOwnedItems,
	hasItem,
	requestPurchase,
	requestTopUp,
} from "../client";
import { createMockPaymentHost } from "../mock";

const catalog = [
	{ contentId: 1, title: "Dark mode", priceUsd: "0.01", priceBaseUnits: "10000" },
	{ contentId: 2, title: "Level pack", priceUsd: "0.05", priceBaseUnits: "50000" },
];

describe("createMockPaymentHost", () => {
	it("answers the catalog and ownership queries", async () => {
		const host = createMockPaymentHost({ catalog, owned: [2] });
		const opts = { window: host.window };
		await expect(getCatalog(opts)).resolves.toHaveLength(2);
		await expect(getOwnedItems(opts)).resolves.toEqual([2]);
		await expect(hasItem(1, opts)).resolves.toBe(false);
		await expect(hasItem(2, opts)).resolves.toBe(true);
	});

	it("records a purchase, then reports the item as already owned", async () => {
		const host = createMockPaymentHost({ catalog });
		const first = await requestPurchase({ contentId: 1, window: host.window });
		expect(first).toMatchObject({ status: "success", alreadyOwned: false });
		expect(host.owned.has(1)).toBe(true);
		const again = await requestPurchase({ contentId: 1, window: host.window });
		expect(again).toMatchObject({ status: "success", alreadyOwned: true });
		expect(host.requests.map((r) => r.type)).toEqual([
			"elata:pay:purchase",
			"elata:pay:purchase",
		]);
	});

	it("fails a purchase of an unknown item", async () => {
		const host = createMockPaymentHost({ catalog });
		await expect(
			requestPurchase({ contentId: 99, window: host.window }),
		).resolves.toMatchObject({ status: "error", error: "purchase_failed" });
	});

	it("lets the test decide purchase and top-up outcomes", async () => {
		const host = createMockPaymentHost({
			catalog,
			onPurchase: () => ({ status: "cancelled" }),
			onTopUp: () => ({ status: "error", error: "top_up_failed" }),
		});
		await expect(
			requestPurchase({ contentId: 1, window: host.window }),
		).resolves.toMatchObject({ status: "cancelled" });
		expect(host.owned.size).toBe(0);
		await expect(
			requestTopUp({ suggestedUsd: "5", window: host.window }),
		).resolves.toMatchObject({ status: "error", error: "top_up_failed" });
		expect(host.requests[1]).toMatchObject({ suggestedUsd: "5" });
	});

	it("answers getBalance with not_permitted unless a balance is given", async () => {
		const closed = createMockPaymentHost();
		await expect(getBalance({ window: closed.window })).rejects.toMatchObject({
			code: "not_permitted",
		});
		const open = createMockPaymentHost({ balanceUsd: "3.5" });
		await expect(getBalance({ window: open.window })).resolves.toEqual({
			balanceUsd: "3.5",
		});
	});

	it("answers every query with queryError when set", async () => {
		const host = createMockPaymentHost({ queryError: "not_authenticated" });
		await expect(getOwnedItems({ window: host.window })).rejects.toMatchObject({
			code: "not_authenticated",
		});
	});

	it("ignores v1 messages, like the real host's v2 handler", async () => {
		const host = createMockPaymentHost({ catalog });
		host.window.parent.postMessage(
			{ type: "elata:iap:request", requestId: "abcdefgh-1234", contentId: 1 },
			"*",
		);
		await new Promise((r) => setTimeout(r, 5));
		expect(host.requests).toHaveLength(0);
	});

	it("stops answering after dispose", async () => {
		const host = createMockPaymentHost({ catalog });
		host.dispose();
		await expect(
			getCatalog({ window: host.window, timeoutMs: 20 }),
		).rejects.toMatchObject({ code: "timeout" });
	});
});
