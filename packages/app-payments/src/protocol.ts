/**
 * Wire protocol v2 between a sandboxed app (client) and the appstore host.
 *
 * Every message is a one-shot request/response over `window.parent.postMessage`.
 * The app sends `{ type: "elata:pay:<op>", v: 2, requestId, ... }`; the host
 * replies with `{ type: "elata:pay:<op>:result", v: 2, requestId, ... }`.
 *
 * The host validates `event.origin` against the app's registered embed origin
 * and replies to that exact origin. The app sends with target origin `"*"`
 * because it does not know its parent's origin; the host-side origin check is
 * what matters, and the client only accepts replies whose `source` is its own
 * parent window.
 *
 * Money never crosses this channel except as display strings: the host always
 * prices from its own records.
 *
 * Protocol v1 (`elata:iap:*`, package 0.x) is retired. The host answers v1
 * messages with an `sdk_outdated` error, and this package no longer speaks it.
 */

export const PROTOCOL_VERSION = 2 as const;

export const PAY_MESSAGE_TYPES = {
	purchase: "elata:pay:purchase",
	purchaseResult: "elata:pay:purchase:result",
	topUp: "elata:pay:topUp",
	topUpResult: "elata:pay:topUp:result",
	getBalance: "elata:pay:getBalance",
	getBalanceResult: "elata:pay:getBalance:result",
	hasItem: "elata:pay:hasItem",
	hasItemResult: "elata:pay:hasItem:result",
	listOwned: "elata:pay:listOwned",
	listOwnedResult: "elata:pay:listOwned:result",
	getCatalog: "elata:pay:getCatalog",
	getCatalogResult: "elata:pay:getCatalog:result",
} as const;

export type PayRequestType =
	| typeof PAY_MESSAGE_TYPES.purchase
	| typeof PAY_MESSAGE_TYPES.topUp
	| typeof PAY_MESSAGE_TYPES.getBalance
	| typeof PAY_MESSAGE_TYPES.hasItem
	| typeof PAY_MESSAGE_TYPES.listOwned
	| typeof PAY_MESSAGE_TYPES.getCatalog;

export type PayResultType = `${PayRequestType}:result`;

/** Host-enforced bounds on `requestId` length. Mirror these on the client. */
export const REQUEST_ID_MIN_LENGTH = 8;
export const REQUEST_ID_MAX_LENGTH = 128;

/** Decimal USD with at most 6 fractional digits, e.g. `"5"` or `"0.05"`. */
export const USD_DECIMAL_PATTERN = /^\d+(\.\d{1,6})?$/;

interface PayEnvelope {
	v: typeof PROTOCOL_VERSION;
	requestId: string;
}

export interface PayPurchaseMessage extends PayEnvelope {
	type: typeof PAY_MESSAGE_TYPES.purchase;
	contentId: number;
	/** Display hint only. The host prices from its own records. */
	priceUsd?: string;
	title?: string;
	description?: string;
}

export interface PayTopUpMessage extends PayEnvelope {
	type: typeof PAY_MESSAGE_TYPES.topUp;
	/** Decimal USD the top-up UI may pre-fill. */
	suggestedUsd?: string;
}

export interface PayGetBalanceMessage extends PayEnvelope {
	type: typeof PAY_MESSAGE_TYPES.getBalance;
}

export interface PayHasItemMessage extends PayEnvelope {
	type: typeof PAY_MESSAGE_TYPES.hasItem;
	contentId: number;
}

export interface PayListOwnedMessage extends PayEnvelope {
	type: typeof PAY_MESSAGE_TYPES.listOwned;
}

export interface PayGetCatalogMessage extends PayEnvelope {
	type: typeof PAY_MESSAGE_TYPES.getCatalog;
}

export type PayRequestMessage =
	| PayPurchaseMessage
	| PayTopUpMessage
	| PayGetBalanceMessage
	| PayHasItemMessage
	| PayListOwnedMessage
	| PayGetCatalogMessage;

/**
 * A single item listing as returned by `getCatalog()`.
 */
export interface CatalogItem {
	contentId: number;
	title: string;
	description?: string | null;
	imageUrl?: string | null;
	/** Decimal USD, e.g. `"0.05"`. */
	priceUsd: string;
	/** USDC base units (6 decimals), e.g. `"50000"` for $0.05. */
	priceBaseUnits: string;
}

/** Any reply from the host: the envelope plus op-specific fields. */
export interface PayResultMessage extends PayEnvelope {
	type: PayResultType;
	[field: string]: unknown;
}

/**
 * True when `value` is a v2 reply of the given result type. Op-specific fields
 * are checked by the caller.
 */
export function isPayResultMessage(
	value: unknown,
	type: PayResultType,
): value is PayResultMessage {
	if (!value || typeof value !== "object") return false;
	const v = value as Record<string, unknown>;
	return (
		v.type === type &&
		v.v === PROTOCOL_VERSION &&
		typeof v.requestId === "string"
	);
}
