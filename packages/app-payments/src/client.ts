/**
 * Client API for sandboxed apps to buy items and read entitlements from the
 * appstore host (protocol v2, `elata:pay:*`).
 *
 * Each call generates a `requestId`, posts one request to `window.parent`,
 * waits for the matching reply from that same parent window, and resolves.
 * The host owns the payment UI, the credit balance and the ownership records;
 * this client only declares intent and reads outcomes.
 */

import {
	type CatalogItem,
	PAY_MESSAGE_TYPES,
	PROTOCOL_VERSION,
	type PayPurchaseMessage,
	type PayRequestMessage,
	type PayResultMessage,
	type PayResultType,
	type PayTopUpMessage,
	REQUEST_ID_MAX_LENGTH,
	REQUEST_ID_MIN_LENGTH,
	USD_DECIMAL_PATTERN,
	isPayResultMessage,
} from "./protocol";

export type { CatalogItem } from "./protocol";

export type AppPaymentsErrorCode =
	| "no_window"
	| "no_parent"
	| "invalid_input"
	| "timeout"
	| "no_crypto"
	| "not_authenticated"
	| "not_permitted"
	| "fetch_failed";

export class AppPaymentsError extends Error {
	readonly code: AppPaymentsErrorCode;
	constructor(code: AppPaymentsErrorCode, message: string) {
		super(message);
		this.name = "AppPaymentsError";
		this.code = code;
	}
}

interface CallOptions {
	/** Pass `Infinity` to wait forever. */
	timeoutMs?: number;
	/** Optional override for testing or a mock host. Defaults to the global `window`. */
	window?: Window;
}

export interface RequestPurchaseInput extends CallOptions {
	/** Integer `contentId` issued by the host when the listing was created. */
	contentId: number;
	/** Display hint only (decimal USD, e.g. `"0.05"`). The host prices from its own records. */
	priceUsd?: string;
	/** Optional display title. The host overrides it from the listing when present. */
	title?: string;
	/** Optional display description. */
	description?: string;
}

export interface PurchaseSuccess {
	status: "success";
	requestId: string;
	/** Credit receipt for this purchase, when the host returns one. */
	receiptId?: string;
	ownershipId?: string;
	/** `true` when the person already owned the item and nothing was charged. */
	alreadyOwned: boolean;
}

export interface PurchaseCancelled {
	status: "cancelled";
	requestId: string;
}

export interface PurchaseInsufficientBalance {
	status: "insufficient_balance";
	requestId: string;
}

export interface PurchaseLimitExceeded {
	status: "limit_exceeded";
	requestId: string;
	reason?: string;
}

export interface PurchaseError {
	status: "error";
	requestId: string;
	/** Short code from the host, e.g. `not_authenticated`, `busy`, `purchase_failed`. */
	error: string;
}

export type PurchaseResult =
	| PurchaseSuccess
	| PurchaseCancelled
	| PurchaseInsufficientBalance
	| PurchaseLimitExceeded
	| PurchaseError;

export type PurchaseStatus = PurchaseResult["status"];

export interface RequestTopUpInput extends CallOptions {
	/** Decimal USD the top-up UI may pre-fill, e.g. `"5"` or `"2.50"`. */
	suggestedUsd?: string;
}

export type TopUpResult =
	| { status: "success"; requestId: string }
	| { status: "cancelled"; requestId: string }
	| { status: "error"; requestId: string; error: string };

export interface Balance {
	/** Decimal USD, display only. */
	balanceUsd: string;
}

/** Options for the read-only queries. */
export interface EntitlementQueryInput extends CallOptions {}

const DEFAULT_INTERACTIVE_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_QUERY_TIMEOUT_MS = 10_000;
const MAX_HOST_ERROR_LENGTH = 200;

function generateRequestId(): string {
	const c = globalThis.crypto;
	if (!c || typeof c.randomUUID !== "function") {
		throw new AppPaymentsError(
			"no_crypto",
			"crypto.randomUUID not available in this environment",
		);
	}
	const requestId = c.randomUUID();
	// crypto.randomUUID is 36 chars, well within host bounds. Re-checking guards
	// against a future ID scheme drifting out of range.
	if (
		requestId.length < REQUEST_ID_MIN_LENGTH ||
		requestId.length > REQUEST_ID_MAX_LENGTH
	) {
		throw new AppPaymentsError(
			"invalid_input",
			`generated requestId outside host bounds [${REQUEST_ID_MIN_LENGTH}, ${REQUEST_ID_MAX_LENGTH}]`,
		);
	}
	return requestId;
}

function resolveParent(override: Window | undefined): {
	targetWindow: Window;
	parent: Window;
} {
	const targetWindow = override ?? globalThis.window;
	if (!targetWindow) {
		throw new AppPaymentsError(
			"no_window",
			"no window available (call app-payments in a browser context)",
		);
	}
	const parent = targetWindow.parent;
	if (!parent || parent === targetWindow) {
		throw new AppPaymentsError(
			"no_parent",
			"app-payments must run inside an iframe with an appstore parent",
		);
	}
	return { targetWindow, parent };
}

function isContentId(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function assertContentId(value: unknown): void {
	if (!isContentId(value)) {
		throw new AppPaymentsError(
			"invalid_input",
			"contentId must be a non-negative integer",
		);
	}
}

function assertOptionalString(value: unknown, name: string): void {
	if (value !== undefined && typeof value !== "string") {
		throw new AppPaymentsError("invalid_input", `${name} must be a string`);
	}
}

function assertTimeout(value: unknown): void {
	if (value !== undefined && (typeof value !== "number" || value < 0)) {
		throw new AppPaymentsError(
			"invalid_input",
			"timeoutMs must be a non-negative number",
		);
	}
}

function hostError(value: unknown): string {
	return typeof value === "string" && value.length > 0
		? value.slice(0, MAX_HOST_ERROR_LENGTH)
		: "unknown error";
}

/** Map a host query error string to an `AppPaymentsError`. */
function queryError(value: unknown): AppPaymentsError {
	const message = hostError(value);
	const code: AppPaymentsErrorCode =
		message === "not_authenticated" || message === "not_permitted"
			? message
			: "fetch_failed";
	return new AppPaymentsError(code, message);
}

type Interpret<T> = (reply: PayResultMessage) => T | AppPaymentsError;

/**
 * Post one request to the parent and resolve with the interpreted reply.
 * Rejects with `AppPaymentsError` on timeout, a failed post, or when
 * `interpret` returns an error.
 */
function ask<T>(
	opts: CallOptions,
	defaultTimeoutMs: number,
	build: (requestId: string) => PayRequestMessage,
	resultType: PayResultType,
	interpret: Interpret<T>,
): Promise<T> {
	assertTimeout(opts.timeoutMs);
	const { targetWindow, parent } = resolveParent(opts.window);
	const requestId = generateRequestId();
	const message = build(requestId);
	const timeoutMs = opts.timeoutMs ?? defaultTimeoutMs;

	return new Promise<T>((resolve, reject) => {
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | null = null;

		const finish = (outcome: T | AppPaymentsError) => {
			if (settled) return;
			settled = true;
			targetWindow.removeEventListener("message", onMessage);
			if (timer !== null) clearTimeout(timer);
			if (outcome instanceof AppPaymentsError) reject(outcome);
			else resolve(outcome);
		};

		const onMessage = (ev: MessageEvent<unknown>) => {
			// Only our own parent can answer. Anything else (another frame, the
			// app itself) is ignored.
			if (ev.source !== parent) return;
			if (!isPayResultMessage(ev.data, resultType)) return;
			if (ev.data.requestId !== requestId) return;
			finish(interpret(ev.data));
		};

		targetWindow.addEventListener("message", onMessage);

		if (timeoutMs !== Number.POSITIVE_INFINITY) {
			timer = setTimeout(() => {
				finish(
					new AppPaymentsError(
						"timeout",
						`no ${resultType} within ${timeoutMs}ms`,
					),
				);
			}, timeoutMs);
		}

		try {
			parent.postMessage(message, "*");
		} catch (e) {
			finish(
				new AppPaymentsError(
					"invalid_input",
					e instanceof Error ? e.message : "postMessage failed",
				),
			);
		}
	});
}

/**
 * Buy one item from the person's credit balance. Resolves with the host's
 * verdict.
 *
 * Payment outcomes (`cancelled`, `error`, `insufficient_balance`,
 * `limit_exceeded`) are resolved values, never rejections. The promise only
 * rejects with `AppPaymentsError` on local failures: invalid input, missing
 * browser APIs, or timeout (default 5 minutes).
 *
 * @example
 *   const result = await requestPurchase({ contentId: 7, priceUsd: "0.05" });
 *   if (result.status === "success") unlock(7); // alreadyOwned: nothing was charged
 */
export function requestPurchase(
	input: RequestPurchaseInput,
): Promise<PurchaseResult> {
	assertContentId(input.contentId);
	assertOptionalString(input.priceUsd, "priceUsd");
	assertOptionalString(input.title, "title");
	assertOptionalString(input.description, "description");

	return ask<PurchaseResult>(
		input,
		DEFAULT_INTERACTIVE_TIMEOUT_MS,
		(requestId) => {
			const message: PayPurchaseMessage = {
				type: PAY_MESSAGE_TYPES.purchase,
				v: PROTOCOL_VERSION,
				requestId,
				contentId: input.contentId,
			};
			if (input.priceUsd !== undefined) message.priceUsd = input.priceUsd;
			if (input.title !== undefined) message.title = input.title;
			if (input.description !== undefined)
				message.description = input.description;
			return message;
		},
		PAY_MESSAGE_TYPES.purchaseResult,
		(reply) => {
			const requestId = reply.requestId;
			switch (reply.status) {
				case "success": {
					const result: PurchaseSuccess = {
						status: "success",
						requestId,
						alreadyOwned: reply.alreadyOwned === true,
					};
					if (typeof reply.receiptId === "string")
						result.receiptId = reply.receiptId;
					if (typeof reply.ownershipId === "string")
						result.ownershipId = reply.ownershipId;
					return result;
				}
				case "cancelled":
					return { status: "cancelled", requestId };
				case "insufficient_balance":
					return { status: "insufficient_balance", requestId };
				case "limit_exceeded": {
					const result: PurchaseLimitExceeded = {
						status: "limit_exceeded",
						requestId,
					};
					if (typeof reply.reason === "string") result.reason = reply.reason;
					return result;
				}
				default:
					return {
						status: "error",
						requestId,
						error: hostError(reply.error),
					};
			}
		},
	);
}

/**
 * Open the host's top-up UI so the person can add credit. Resolves `success`
 * only if the balance grew. Same rejection rules as `requestPurchase`.
 *
 * @example
 *   const result = await requestTopUp({ suggestedUsd: "5" });
 */
export function requestTopUp(
	input: RequestTopUpInput = {},
): Promise<TopUpResult> {
	if (
		input.suggestedUsd !== undefined &&
		(typeof input.suggestedUsd !== "string" ||
			!USD_DECIMAL_PATTERN.test(input.suggestedUsd))
	) {
		throw new AppPaymentsError(
			"invalid_input",
			'suggestedUsd must be a decimal USD string such as "5" or "2.50"',
		);
	}

	return ask<TopUpResult>(
		input,
		DEFAULT_INTERACTIVE_TIMEOUT_MS,
		(requestId) => {
			const message: PayTopUpMessage = {
				type: PAY_MESSAGE_TYPES.topUp,
				v: PROTOCOL_VERSION,
				requestId,
			};
			if (input.suggestedUsd !== undefined)
				message.suggestedUsd = input.suggestedUsd;
			return message;
		},
		PAY_MESSAGE_TYPES.topUpResult,
		(reply) => {
			const requestId = reply.requestId;
			if (reply.status === "success") return { status: "success", requestId };
			if (reply.status === "cancelled")
				return { status: "cancelled", requestId };
			return { status: "error", requestId, error: hostError(reply.error) };
		},
	);
}

/**
 * Read the person's credit balance, for display only. Hosts may decline to
 * share it; then this rejects with `AppPaymentsError` code `not_permitted`.
 */
export function getBalance(opts: EntitlementQueryInput = {}): Promise<Balance> {
	return ask<Balance>(
		opts,
		DEFAULT_QUERY_TIMEOUT_MS,
		(requestId) => ({
			type: PAY_MESSAGE_TYPES.getBalance,
			v: PROTOCOL_VERSION,
			requestId,
		}),
		PAY_MESSAGE_TYPES.getBalanceResult,
		(reply) => {
			if (reply.error !== undefined) return queryError(reply.error);
			if (typeof reply.balanceUsd !== "string")
				return new AppPaymentsError("fetch_failed", "malformed balance reply");
			return { balanceUsd: reply.balanceUsd };
		},
	);
}

/**
 * Ask whether the signed-in person owns one item.
 *
 * @example
 *   if (await hasItem(7)) unlockPermanentSkin();
 */
export function hasItem(
	contentId: number,
	opts: EntitlementQueryInput = {},
): Promise<boolean> {
	assertContentId(contentId);
	return ask<boolean>(
		opts,
		DEFAULT_QUERY_TIMEOUT_MS,
		(requestId) => ({
			type: PAY_MESSAGE_TYPES.hasItem,
			v: PROTOCOL_VERSION,
			requestId,
			contentId,
		}),
		PAY_MESSAGE_TYPES.hasItemResult,
		(reply) => {
			if (reply.error !== undefined) return queryError(reply.error);
			return reply.owned === true;
		},
	);
}

/**
 * List every `contentId` the signed-in person owns in this app, sorted
 * ascending without duplicates. Re-derive ownership on startup; don't store it.
 *
 * @example
 *   const owned = await getOwnedItems();
 *   owned.forEach(applyBenefit);
 */
export function getOwnedItems(
	opts: EntitlementQueryInput = {},
): Promise<number[]> {
	return ask<number[]>(
		opts,
		DEFAULT_QUERY_TIMEOUT_MS,
		(requestId) => ({
			type: PAY_MESSAGE_TYPES.listOwned,
			v: PROTOCOL_VERSION,
			requestId,
		}),
		PAY_MESSAGE_TYPES.listOwnedResult,
		(reply) => {
			if (reply.error !== undefined) return queryError(reply.error);
			const ids = Array.isArray(reply.ownedContentIds)
				? reply.ownedContentIds.filter(isContentId)
				: [];
			return [...new Set(ids)].sort((a, b) => a - b);
		},
	);
}

function toCatalogItem(raw: unknown): CatalogItem | null {
	if (!raw || typeof raw !== "object") return null;
	const item = raw as Record<string, unknown>;
	if (
		!isContentId(item.contentId) ||
		typeof item.title !== "string" ||
		typeof item.priceUsd !== "string" ||
		typeof item.priceBaseUnits !== "string"
	) {
		return null;
	}
	return {
		contentId: item.contentId,
		title: item.title,
		description: typeof item.description === "string" ? item.description : null,
		imageUrl: typeof item.imageUrl === "string" ? item.imageUrl : null,
		priceUsd: item.priceUsd,
		priceBaseUnits: item.priceBaseUnits,
	};
}

/**
 * List the app's active items with host-authoritative titles and prices.
 * Malformed entries are skipped.
 *
 * @example
 *   for (const item of await getCatalog()) renderTile(item.title, item.priceUsd);
 */
export function getCatalog(
	opts: EntitlementQueryInput = {},
): Promise<CatalogItem[]> {
	return ask<CatalogItem[]>(
		opts,
		DEFAULT_QUERY_TIMEOUT_MS,
		(requestId) => ({
			type: PAY_MESSAGE_TYPES.getCatalog,
			v: PROTOCOL_VERSION,
			requestId,
		}),
		PAY_MESSAGE_TYPES.getCatalogResult,
		(reply) => {
			if (reply.error !== undefined) return queryError(reply.error);
			if (!Array.isArray(reply.items)) return [];
			const items: CatalogItem[] = [];
			for (const raw of reply.items) {
				const item = toCatalogItem(raw);
				if (item) items.push(item);
			}
			return items;
		},
	);
}
