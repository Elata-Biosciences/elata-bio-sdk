# Migrating from 0.x to 2.0

`@elata-biosciences/app-payments` 2.0 speaks payments protocol v2 (`elata:pay:*`). The appstore no longer answers protocol v1 (`elata:iap:*`, package 0.x): every v1 request gets an error whose code is `sdk_outdated`, no checkout opens and nothing is charged. An app on 0.3.x has to update and ship a new release to sell items again.

Purchases now settle from the person's prepaid credit balance instead of an on-chain USDC transaction. Items bought before the change are still owned, so `hasItem` and `getOwnedItems` keep returning them.

## Steps

1. Update the dependency: `pnpm add @elata-biosciences/app-payments@^2`.
2. Apply the changes below.
3. Rebuild and upload a new release of your app.

## What changed

| 0.x | 2.0 |
|-----|-----|
| `requestPurchase({ priceUsdc })` | `requestPurchase({ priceUsd })`. Still a display hint only. |
| `result.txHash` on success | Gone. Use `result.alreadyOwned` (and `receiptId` if you need a reference). |
| "Empty `txHash` means already owned" | `result.alreadyOwned === true`. Nothing was charged. |
| `status`: `success`, `cancelled`, `error` | Adds `insufficient_balance` and `limit_exceeded`. Handle them like `error` in your UI. |
| `CatalogItem.priceUsdc` (base units) | `CatalogItem.priceUsd` (decimal, `"0.05"`) and `CatalogItem.priceBaseUnits` (base units, `"50000"`). |
| No top-up | `requestTopUp({ suggestedUsd? })` opens the host's top-up UI. |
| No balance | `getBalance()` (the appstore currently answers `not_permitted`). |
| Hand-written fake parent in tests | `createMockPaymentHost` from `@elata-biosciences/app-payments/mock`. |
| Error codes | Adds `not_permitted`. |

## Before and after

```ts
// 0.x
const result = await requestPurchase({ contentId: 7, priceUsdc: "$0.05" });
if (result.status === "success") {
  if (!result.txHash) console.log("already owned");
  unlock(7);
}

// 2.0
const result = await requestPurchase({ contentId: 7, priceUsd: "0.05" });
if (result.status === "success") {
  if (result.alreadyOwned) console.log("already owned, nothing charged");
  unlock(7);
}
```

```ts
// 0.x: format base units yourself
const label = `$${(Number(item.priceUsdc) / 1e6).toFixed(2)}`;

// 2.0: the host sends a decimal string
const label = `$${item.priceUsd}`;
```

## What an old app sees

If an app still runs 0.3.x, the appstore replies to each v1 request with:

- `code`: `sdk_outdated`
- `error`: `sdk_outdated: This app uses a retired payments SDK. Update @elata-biosciences/app-payments to 2.x and redeploy.`

A 0.3.x `requestPurchase` resolves `{ status: "error", error: "sdk_outdated: ..." }`, and its queries reject with `AppPaymentsError` code `fetch_failed` carrying that message.
