import {
	AppPaymentsError,
	getBalance,
	getCatalog,
	getOwnedItems,
	hasItem,
	requestPurchase,
	requestTopUp,
} from "../client";
import { PAY_MESSAGE_TYPES, PROTOCOL_VERSION } from "../protocol";

/**
 * A fake iframe window with a distinct parent. The parent records posted
 * messages; replies are dispatched back to the child with `source === parent`.
 */
function buildIframeWindow() {
	const childListeners: Array<(ev: MessageEvent) => void> = [];
	const parentMessages: Array<{ data: unknown; targetOrigin: string }> = [];

	const parentWindow = {
		postMessage: (data: unknown, targetOrigin: string) => {
			parentMessages.push({ data, targetOrigin });
		},
	} as unknown as Window;

	const childWindow = {
		parent: parentWindow,
		addEventListener: (type: string, fn: EventListener) => {
			if (type === "message")
				childListeners.push(fn as (ev: MessageEvent) => void);
		},
		removeEventListener: (type: string, fn: EventListener) => {
			if (type !== "message") return;
			const i = childListeners.indexOf(fn as (ev: MessageEvent) => void);
			if (i >= 0) childListeners.splice(i, 1);
		},
	} as unknown as Window;

	const dispatch = (payload: unknown, source: unknown) => {
		const event = { data: payload, source } as unknown as MessageEvent;
		for (const fn of [...childListeners]) fn(event);
	};

	const last = () =>
		parentMessages[parentMessages.length - 1].data as Record<string, unknown>;

	return {
		childWindow,
		parentMessages,
		last,
		replyFromParent: (payload: unknown) => dispatch(payload, parentWindow),
		replyFromOther: (payload: unknown) => dispatch(payload, {}),
		/** Reply to the last request with the given result type and fields. */
		answer: (type: string, fields: Record<string, unknown>) =>
			dispatch(
				{ type, v: PROTOCOL_VERSION, requestId: last().requestId, ...fields },
				parentWindow,
			),
		listenerCount: () => childListeners.length,
	};
}

afterEach(() => {
	jest.useRealTimers();
});

describe("protocol v2 envelope", () => {
	it.each([
		["requestPurchase", (w: Window) => requestPurchase({ contentId: 1, window: w })],
		["requestTopUp", (w: Window) => requestTopUp({ window: w })],
		["getBalance", (w: Window) => getBalance({ window: w })],
		["hasItem", (w: Window) => hasItem(1, { window: w })],
		["getOwnedItems", (w: Window) => getOwnedItems({ window: w })],
		["getCatalog", (w: Window) => getCatalog({ window: w })],
	])("%s sends v: 2 in the elata:pay namespace, never elata:iap", (_name, call) => {
		jest.useFakeTimers();
		const fx = buildIframeWindow();
		const pending = (call as (w: Window) => Promise<unknown>)(fx.childWindow);
		pending.catch(() => undefined);
		const msg = fx.last();
		expect(msg.v).toBe(2);
		expect(String(msg.type).startsWith("elata:pay:")).toBe(true);
		expect(String(msg.type)).not.toContain("elata:iap");
		expect(typeof msg.requestId).toBe("string");
		expect((msg.requestId as string).length).toBeGreaterThanOrEqual(8);
		expect(fx.parentMessages[0].targetOrigin).toBe("*");
		jest.runOnlyPendingTimers();
	});

	it("ignores a reply without v: 2 or in the old namespace, and keeps waiting", async () => {
		jest.useFakeTimers();
		const fx = buildIframeWindow();
		const promise = hasItem(3, { window: fx.childWindow, timeoutMs: 1000 });
		fx.replyFromParent({
			type: PAY_MESSAGE_TYPES.hasItemResult,
			requestId: fx.last().requestId,
			owned: true,
		});
		fx.replyFromParent({
			type: "elata:iap:hasItem:result",
			v: 2,
			requestId: fx.last().requestId,
			owned: true,
		});
		jest.advanceTimersByTime(1000);
		await expect(promise).rejects.toMatchObject({ code: "timeout" });
	});
});

describe("requestPurchase", () => {
	it("posts contentId and the display hints", async () => {
		const fx = buildIframeWindow();
		const promise = requestPurchase({
			contentId: 7,
			priceUsd: "0.05",
			title: "Chicken",
			description: "Unlocks next level",
			window: fx.childWindow,
		});
		expect(fx.last()).toMatchObject({
			type: PAY_MESSAGE_TYPES.purchase,
			contentId: 7,
			priceUsd: "0.05",
			title: "Chicken",
			description: "Unlocks next level",
		});
		expect(fx.last()).not.toHaveProperty("priceUsdc");
		fx.answer(PAY_MESSAGE_TYPES.purchaseResult, { status: "cancelled" });
		await promise;
	});

	it("resolves success with receipt and alreadyOwned false", async () => {
		const fx = buildIframeWindow();
		const promise = requestPurchase({ contentId: 1, window: fx.childWindow });
		fx.answer(PAY_MESSAGE_TYPES.purchaseResult, {
			status: "success",
			receiptId: "r1",
			ownershipId: "o1",
		});
		await expect(promise).resolves.toEqual({
			status: "success",
			requestId: fx.last().requestId,
			receiptId: "r1",
			ownershipId: "o1",
			alreadyOwned: false,
		});
	});

	it("resolves success with alreadyOwned true when nothing was charged", async () => {
		const fx = buildIframeWindow();
		const promise = requestPurchase({ contentId: 1, window: fx.childWindow });
		fx.answer(PAY_MESSAGE_TYPES.purchaseResult, {
			status: "success",
			alreadyOwned: true,
		});
		const result = await promise;
		expect(result).toMatchObject({ status: "success", alreadyOwned: true });
		expect(result).not.toHaveProperty("txHash");
	});

	it.each([
		[{ status: "cancelled" }, { status: "cancelled" }],
		[{ status: "insufficient_balance" }, { status: "insufficient_balance" }],
		[
			{ status: "limit_exceeded", reason: "daily_cap" },
			{ status: "limit_exceeded", reason: "daily_cap" },
		],
		[{ status: "error", error: "busy" }, { status: "error", error: "busy" }],
		[{ status: "weird" }, { status: "error", error: "unknown error" }],
	])("maps host outcome %j", async (outcome, expected) => {
		const fx = buildIframeWindow();
		const promise = requestPurchase({ contentId: 1, window: fx.childWindow });
		fx.answer(PAY_MESSAGE_TYPES.purchaseResult, outcome);
		await expect(promise).resolves.toMatchObject(expected);
	});

	it("ignores replies from another source, another requestId or another type", async () => {
		const fx = buildIframeWindow();
		const promise = requestPurchase({ contentId: 1, window: fx.childWindow });
		const requestId = fx.last().requestId;
		fx.replyFromOther({
			type: PAY_MESSAGE_TYPES.purchaseResult,
			v: 2,
			requestId,
			status: "success",
		});
		fx.replyFromParent({
			type: PAY_MESSAGE_TYPES.purchaseResult,
			v: 2,
			requestId: "someone-else-123",
			status: "success",
		});
		fx.replyFromParent({
			type: PAY_MESSAGE_TYPES.topUpResult,
			v: 2,
			requestId,
			status: "success",
		});
		fx.answer(PAY_MESSAGE_TYPES.purchaseResult, { status: "cancelled" });
		await expect(promise).resolves.toMatchObject({ status: "cancelled" });
	});

	it("removes its listener once settled", async () => {
		const fx = buildIframeWindow();
		const promise = requestPurchase({ contentId: 1, window: fx.childWindow });
		expect(fx.listenerCount()).toBe(1);
		fx.answer(PAY_MESSAGE_TYPES.purchaseResult, { status: "cancelled" });
		await promise;
		expect(fx.listenerCount()).toBe(0);
	});

	it("rejects with timeout (default 5 minutes)", async () => {
		jest.useFakeTimers();
		const fx = buildIframeWindow();
		const promise = requestPurchase({ contentId: 1, window: fx.childWindow });
		jest.advanceTimersByTime(5 * 60_000 - 1);
		expect(fx.listenerCount()).toBe(1);
		jest.advanceTimersByTime(1);
		await expect(promise).rejects.toMatchObject({ code: "timeout" });
		expect(fx.listenerCount()).toBe(0);
	});

	it.each([
		[{ contentId: -1 }],
		[{ contentId: 1.5 }],
		[{ contentId: "7" }],
		[{ contentId: 1, priceUsd: 5 }],
		[{ contentId: 1, title: 1 }],
		[{ contentId: 1, description: {} }],
		[{ contentId: 1, timeoutMs: "5" }],
	])("throws invalid_input for %j", (input) => {
		const fx = buildIframeWindow();
		expect(() =>
			requestPurchase({ ...(input as object), window: fx.childWindow } as never),
		).toThrow(expect.objectContaining({ code: "invalid_input" }));
		expect(fx.parentMessages).toHaveLength(0);
	});

	it("throws no_parent outside an iframe", () => {
		const self = {} as { parent?: unknown };
		self.parent = self;
		expect(() =>
			requestPurchase({ contentId: 1, window: self as unknown as Window }),
		).toThrow(expect.objectContaining({ code: "no_parent" }));
	});

	it("throws AppPaymentsError instances", () => {
		const fx = buildIframeWindow();
		expect(() =>
			requestPurchase({ contentId: -1, window: fx.childWindow }),
		).toThrow(AppPaymentsError);
	});
});

describe("requestTopUp", () => {
	it("posts suggestedUsd and resolves success", async () => {
		const fx = buildIframeWindow();
		const promise = requestTopUp({ suggestedUsd: "5", window: fx.childWindow });
		expect(fx.last()).toMatchObject({
			type: PAY_MESSAGE_TYPES.topUp,
			suggestedUsd: "5",
		});
		fx.answer(PAY_MESSAGE_TYPES.topUpResult, { status: "success" });
		await expect(promise).resolves.toEqual({
			status: "success",
			requestId: fx.last().requestId,
		});
	});

	it("maps cancelled and error", async () => {
		const fx = buildIframeWindow();
		const a = requestTopUp({ window: fx.childWindow });
		fx.answer(PAY_MESSAGE_TYPES.topUpResult, { status: "cancelled" });
		await expect(a).resolves.toMatchObject({ status: "cancelled" });
		const b = requestTopUp({ window: fx.childWindow });
		fx.answer(PAY_MESSAGE_TYPES.topUpResult, {
			status: "error",
			error: "top_up_failed",
		});
		await expect(b).resolves.toMatchObject({
			status: "error",
			error: "top_up_failed",
		});
	});

	it.each(["5.1234567", "-1", "$5", "five"])(
		"throws invalid_input for suggestedUsd %s",
		(suggestedUsd) => {
			const fx = buildIframeWindow();
			expect(() =>
				requestTopUp({ suggestedUsd, window: fx.childWindow }),
			).toThrow(expect.objectContaining({ code: "invalid_input" }));
		},
	);
});

describe("getBalance", () => {
	it("resolves balanceUsd", async () => {
		const fx = buildIframeWindow();
		const promise = getBalance({ window: fx.childWindow });
		fx.answer(PAY_MESSAGE_TYPES.getBalanceResult, { balanceUsd: "4.2" });
		await expect(promise).resolves.toEqual({ balanceUsd: "4.2" });
	});

	it("rejects not_permitted when the host keeps the balance private", async () => {
		const fx = buildIframeWindow();
		const promise = getBalance({ window: fx.childWindow });
		fx.answer(PAY_MESSAGE_TYPES.getBalanceResult, { error: "not_permitted" });
		await expect(promise).rejects.toMatchObject({ code: "not_permitted" });
	});

	it("rejects fetch_failed on a malformed reply", async () => {
		const fx = buildIframeWindow();
		const promise = getBalance({ window: fx.childWindow });
		fx.answer(PAY_MESSAGE_TYPES.getBalanceResult, { balanceUsd: 4.2 });
		await expect(promise).rejects.toMatchObject({ code: "fetch_failed" });
	});
});

describe("hasItem", () => {
	it("posts contentId and resolves the owned flag", async () => {
		const fx = buildIframeWindow();
		const promise = hasItem(9, { window: fx.childWindow });
		expect(fx.last()).toMatchObject({
			type: PAY_MESSAGE_TYPES.hasItem,
			contentId: 9,
		});
		fx.answer(PAY_MESSAGE_TYPES.hasItemResult, { owned: true });
		await expect(promise).resolves.toBe(true);
	});

	it.each([
		["not_authenticated", "not_authenticated"],
		["not_permitted", "not_permitted"],
		["fetch_failed", "fetch_failed"],
		["app_not_found", "fetch_failed"],
	])("maps host error %s to code %s", async (error, code) => {
		const fx = buildIframeWindow();
		const promise = hasItem(1, { window: fx.childWindow });
		fx.answer(PAY_MESSAGE_TYPES.hasItemResult, { error });
		await expect(promise).rejects.toMatchObject({ code, message: error });
	});

	it("rejects with timeout after 10 seconds by default", async () => {
		jest.useFakeTimers();
		const fx = buildIframeWindow();
		const promise = hasItem(1, { window: fx.childWindow });
		jest.advanceTimersByTime(10_000);
		await expect(promise).rejects.toMatchObject({ code: "timeout" });
	});

	it("throws invalid_input for a bad contentId", () => {
		const fx = buildIframeWindow();
		expect(() => hasItem(-3, { window: fx.childWindow })).toThrow(
			expect.objectContaining({ code: "invalid_input" }),
		);
	});
});

describe("getOwnedItems", () => {
	it("returns valid ids sorted without duplicates", async () => {
		const fx = buildIframeWindow();
		const promise = getOwnedItems({ window: fx.childWindow });
		fx.answer(PAY_MESSAGE_TYPES.listOwnedResult, {
			ownedContentIds: [7, 1, 7, "3", -2, 4.5, 4],
		});
		await expect(promise).resolves.toEqual([1, 4, 7]);
	});

	it("rejects not_authenticated", async () => {
		const fx = buildIframeWindow();
		const promise = getOwnedItems({ window: fx.childWindow });
		fx.answer(PAY_MESSAGE_TYPES.listOwnedResult, {
			error: "not_authenticated",
		});
		await expect(promise).rejects.toMatchObject({ code: "not_authenticated" });
	});
});

describe("getCatalog", () => {
	it("returns well-formed items with priceUsd and priceBaseUnits, skipping bad ones", async () => {
		const fx = buildIframeWindow();
		const promise = getCatalog({ window: fx.childWindow });
		fx.answer(PAY_MESSAGE_TYPES.getCatalogResult, {
			items: [
				{
					contentId: 1,
					title: "Dark mode",
					priceUsd: "0.05",
					priceBaseUnits: "50000",
				},
				{ contentId: 2, title: "Old shape", priceUsdc: "50000" },
				null,
			],
		});
		await expect(promise).resolves.toEqual([
			{
				contentId: 1,
				title: "Dark mode",
				description: null,
				imageUrl: null,
				priceUsd: "0.05",
				priceBaseUnits: "50000",
			},
		]);
	});

	it("rejects fetch_failed on a host error", async () => {
		const fx = buildIframeWindow();
		const promise = getCatalog({ window: fx.childWindow });
		fx.answer(PAY_MESSAGE_TYPES.getCatalogResult, { error: "fetch_failed" });
		await expect(promise).rejects.toMatchObject({ code: "fetch_failed" });
	});
});
