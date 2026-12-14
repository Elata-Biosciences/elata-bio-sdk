/**
 * In-memory stand-in for the appstore payments host, for tests and local
 * development. It speaks protocol v2 exactly as the real host does, so an app
 * can exercise every branch without an appstore, an account or a balance.
 *
 * A real app ships none of this: import it only from tests or dev-only code.
 *
 * @example
 *   import { createMockPaymentHost } from "@elata-biosciences/app-payments/mock";
 *   import { requestPurchase } from "@elata-biosciences/app-payments";
 *
 *   const host = createMockPaymentHost({
 *     catalog: [{ contentId: 1, title: "Dark mode", priceUsd: "0.05", priceBaseUnits: "50000" }],
 *   });
 *   const result = await requestPurchase({ contentId: 1, window: host.window });
 *   // result.status === "success"; host.owned has 1
 */

import {
	type CatalogItem,
	PAY_MESSAGE_TYPES,
	PROTOCOL_VERSION,
	REQUEST_ID_MAX_LENGTH,
	REQUEST_ID_MIN_LENGTH,
} from "./protocol";

export type MockPurchaseOutcome =
	| {
			status: "success";
			receiptId?: string;
			ownershipId?: string;
			alreadyOwned?: boolean;
	  }
	| { status: "cancelled" }
	| { status: "insufficient_balance" }
	| { status: "limit_exceeded"; reason?: string }
	| { status: "error"; error: string };

export type MockTopUpOutcome =
	| { status: "success" }
	| { status: "cancelled" }
	| { status: "error"; error: string };

/** A request the mock host received, after validation. */
export interface MockHostRequest {
	type: string;
	requestId: string;
	[field: string]: unknown;
}

export interface MockPaymentHostOptions {
	/** Items `getCatalog()` returns and `requestPurchase()` can buy. */
	catalog?: CatalogItem[];
	/** Content ids the person already owns. */
	owned?: number[];
	/**
	 * Credit balance in decimal USD. Leave it out to answer `getBalance()` with
	 * `not_permitted`, as the live host does today.
	 */
	balanceUsd?: string;
	/** Answer every query with this error (e.g. `"not_authenticated"`). */
	queryError?: string;
	/**
	 * Decide a purchase. Defaults to: unknown item → `error: "purchase_failed"`,
	 * owned item → `success` with `alreadyOwned: true`, otherwise `success`.
	 * A `success` that is not `alreadyOwned` records the item as owned.
	 */
	onPurchase?: (
		request: { contentId: number; requestId: string },
		state: { owned: ReadonlySet<number> },
	) => MockPurchaseOutcome | Promise<MockPurchaseOutcome>;
	/** Decide a top-up. Defaults to `success`. */
	onTopUp?: (request: {
		suggestedUsd?: string;
		requestId: string;
	}) => MockTopUpOutcome | Promise<MockTopUpOutcome>;
	/** Delay before each reply, in ms. Defaults to 0 (next task). */
	latencyMs?: number;
}

export interface MockPaymentHost {
	/** Pass this as the `window` option of every app-payments call. */
	window: Window;
	/** What the person owns right now. Mutable. */
	owned: Set<number>;
	/** Every well-formed v2 request received, in order. */
	requests: MockHostRequest[];
	/** Stop answering: later requests time out on the client. */
	dispose(): void;
}

function isRequestId(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length >= REQUEST_ID_MIN_LENGTH &&
		value.length <= REQUEST_ID_MAX_LENGTH
	);
}

function isContentId(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function createMockPaymentHost(
	options: MockPaymentHostOptions = {},
): MockPaymentHost {
	const catalog = [...(options.catalog ?? [])];
	const owned = new Set<number>(options.owned ?? []);
	const requests: MockHostRequest[] = [];
	const listeners = new Set<(ev: MessageEvent) => void>();
	let disposed = false;

	const parent = {
		postMessage(data: unknown) {
			if (disposed) return;
			void handle(data);
		},
	} as unknown as Window;

	const child = {
		parent,
		addEventListener(type: string, fn: EventListener) {
			if (type === "message") listeners.add(fn as (ev: MessageEvent) => void);
		},
		removeEventListener(type: string, fn: EventListener) {
			if (type === "message")
				listeners.delete(fn as (ev: MessageEvent) => void);
		},
	} as unknown as Window;

	const reply = (type: string, requestId: string, payload: object) => {
		const data = { type, v: PROTOCOL_VERSION, requestId, ...payload };
		setTimeout(() => {
			if (disposed) return;
			const event = { data, source: parent } as unknown as MessageEvent;
			for (const fn of [...listeners]) fn(event);
		}, options.latencyMs ?? 0);
	};

	const defaultPurchase = (contentId: number): MockPurchaseOutcome => {
		if (!catalog.some((item) => item.contentId === contentId))
			return { status: "error", error: "purchase_failed" };
		if (owned.has(contentId)) return { status: "success", alreadyOwned: true };
		return {
			status: "success",
			receiptId: `mock-receipt-${requests.length}`,
			alreadyOwned: false,
		};
	};

	async function handle(data: unknown): Promise<void> {
		if (!data || typeof data !== "object") return;
		const m = data as Record<string, unknown>;
		if (m.v !== PROTOCOL_VERSION || typeof m.type !== "string") return;
		if (!isRequestId(m.requestId)) return;
		const requestId = m.requestId;
		const query = (type: string, payload: () => object) =>
			reply(
				type,
				requestId,
				options.queryError !== undefined
					? { error: options.queryError }
					: payload(),
			);

		switch (m.type) {
			case PAY_MESSAGE_TYPES.getCatalog:
				requests.push({ type: m.type, requestId });
				query(PAY_MESSAGE_TYPES.getCatalogResult, () => ({ items: catalog }));
				return;
			case PAY_MESSAGE_TYPES.listOwned:
				requests.push({ type: m.type, requestId });
				query(PAY_MESSAGE_TYPES.listOwnedResult, () => ({
					ownedContentIds: [...owned].sort((a, b) => a - b),
				}));
				return;
			case PAY_MESSAGE_TYPES.hasItem: {
				if (!isContentId(m.contentId)) return;
				const contentId = m.contentId;
				requests.push({ type: m.type, requestId, contentId });
				query(PAY_MESSAGE_TYPES.hasItemResult, () => ({
					owned: owned.has(contentId),
				}));
				return;
			}
			case PAY_MESSAGE_TYPES.getBalance:
				requests.push({ type: m.type, requestId });
				query(PAY_MESSAGE_TYPES.getBalanceResult, () =>
					options.balanceUsd === undefined
						? { error: "not_permitted" }
						: { balanceUsd: options.balanceUsd },
				);
				return;
			case PAY_MESSAGE_TYPES.purchase: {
				if (!isContentId(m.contentId)) return;
				const contentId = m.contentId;
				requests.push({ type: m.type, requestId, contentId });
				let outcome: MockPurchaseOutcome;
				try {
					outcome = options.onPurchase
						? await options.onPurchase({ contentId, requestId }, { owned })
						: defaultPurchase(contentId);
				} catch {
					outcome = { status: "error", error: "purchase_failed" };
				}
				if (outcome.status === "success" && !outcome.alreadyOwned)
					owned.add(contentId);
				reply(PAY_MESSAGE_TYPES.purchaseResult, requestId, outcome);
				return;
			}
			case PAY_MESSAGE_TYPES.topUp: {
				const suggestedUsd =
					typeof m.suggestedUsd === "string" ? m.suggestedUsd : undefined;
				requests.push({ type: m.type, requestId, suggestedUsd });
				let outcome: MockTopUpOutcome;
				try {
					outcome = options.onTopUp
						? await options.onTopUp({ suggestedUsd, requestId })
						: { status: "success" };
				} catch {
					outcome = { status: "error", error: "top_up_failed" };
				}
				reply(PAY_MESSAGE_TYPES.topUpResult, requestId, outcome);
				return;
			}
			default:
				return;
		}
	}

	return {
		window: child,
		owned,
		requests,
		dispose() {
			disposed = true;
			listeners.clear();
		},
	};
}
