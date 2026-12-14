/**
 * Public API for sandboxed apps (payments protocol v2, `elata:pay:*`). The
 * appstore host answers inside the parent frame; apps just `await` these calls.
 *
 * A mock host for tests and local development is a separate entry point:
 * `@elata-biosciences/app-payments/mock`.
 */

export {
	AppPaymentsError,
	getBalance,
	getCatalog,
	getOwnedItems,
	hasItem,
	requestPurchase,
	requestTopUp,
} from "./client";
export type {
	AppPaymentsErrorCode,
	Balance,
	CatalogItem,
	EntitlementQueryInput,
	PurchaseCancelled,
	PurchaseError,
	PurchaseInsufficientBalance,
	PurchaseLimitExceeded,
	PurchaseResult,
	PurchaseStatus,
	PurchaseSuccess,
	RequestPurchaseInput,
	RequestTopUpInput,
	TopUpResult,
} from "./client";
export { PROTOCOL_VERSION } from "./protocol";
