# @elata-biosciences/app-payments

In-app purchases for sandboxed apps running in the [Elata appstore](https://github.com/Elata-Biosciences/elata-appstore).

The appstore renders apps inside a sandboxed iframe with no wallet, backend or session access. This package lets the app **buy an item** from the person's prepaid credit balance and **read what they own**, all over `postMessage`. The parent frame owns the checkout, the balance and the ownership records. Your app declares intent and reads outcomes.

> **2.0 is a breaking release.** It speaks payments protocol v2 (`elata:pay:*`, `v: 2`). Protocol v1 (`elata:iap:*`, package 0.x) is retired: the appstore answers v1 messages with an `sdk_outdated` error, so apps on 0.3.x can no longer buy or read items. Upgrade with [MIGRATION.md](./MIGRATION.md).

## Install

```sh
pnpm add @elata-biosciences/app-payments@^2
```

## The API surface

```ts
import {
  requestPurchase,
  requestTopUp,
  getBalance,
  hasItem,
  getOwnedItems,
  getCatalog,
  AppPaymentsError,
} from "@elata-biosciences/app-payments";
```

| Function | Signature | Returns | Use it to |
|----------|-----------|---------|-----------|
| `requestPurchase` | `(input: RequestPurchaseInput)` | `Promise<PurchaseResult>` | Buy one item from credit; opens the host checkout |
| `requestTopUp` | `(input?: RequestTopUpInput)` | `Promise<TopUpResult>` | Open the host's top-up UI |
| `getBalance` | `(opts?)` | `Promise<{ balanceUsd }>` | Show the balance (hosts may decline: `not_permitted`) |
| `hasItem` | `(contentId: number, opts?)` | `Promise<boolean>` | Check whether the person owns one item |
| `getOwnedItems` | `(opts?)` | `Promise<number[]>` | List every owned `contentId` (sorted, unique) |
| `getCatalog` | `(opts?)` | `Promise<CatalogItem[]>` | List the app's items with host prices |

Every function takes an optional `timeoutMs` (pass `Infinity` to wait forever) and an optional `window` (for tests or the mock host).

You are responsible for exactly two things: **read entitlements to decide what to show**, and **react to the purchase result** (grant the benefit on success; handle the other outcomes gracefully). The host does everything else.

## The correct flow

Gate the UI on ownership first, then purchase, then apply the benefit:

```ts
import {
  getCatalog,
  getOwnedItems,
  requestPurchase,
  AppPaymentsError,
} from "@elata-biosciences/app-payments";

// 1. Read the catalog and what the person already owns.
const [items, owned] = await Promise.all([getCatalog(), getOwnedItems()]);
const ownedSet = new Set(owned);

// 2. Render: owned items show "Use", unowned show "Buy" with item.priceUsd.

// 3. Buy. Branch on result.status.
async function buy(item) {
  try {
    const result = await requestPurchase({
      contentId: item.contentId,
      priceUsd: item.priceUsd, // display hint only
      title: item.title,
    });
    switch (result.status) {
      case "success":
        // result.alreadyOwned === true means nothing was charged.
        ownedSet.add(item.contentId);
        applyBenefit(item.contentId);
        break;
      case "cancelled":
        break; // the person backed out
      case "insufficient_balance":
      case "limit_exceeded":
      case "error":
        showError(result.status === "error" ? result.error : result.status);
        break;
    }
  } catch (err) {
    // Thrown only for SDK-level problems (no parent, bad input, timeout).
    showError(err instanceof AppPaymentsError ? `${err.code}: ${err.message}` : String(err));
  }
}

// 4. On startup, re-derive ownership and re-apply. The host is the source of
// truth, so the benefit survives reloads without local persistence.
for (const id of owned) applyBenefit(id);
```

## Purchasing

```ts
requestPurchase({ contentId: number; priceUsd?: string; title?: string; description?: string; timeoutMs?; window? })
```

`priceUsd`, `title` and `description` are **display hints only**. The host prices from its own records and shows the person the real price; if it changed, nothing is charged until they confirm. The default timeout is **5 minutes**.

`PurchaseResult` is a discriminated union. Branch on `status`:

```ts
{ status: "success", requestId, alreadyOwned: boolean, receiptId?: string, ownershipId?: string }
{ status: "cancelled", requestId }
{ status: "insufficient_balance", requestId }
{ status: "limit_exceeded", requestId, reason?: string }
{ status: "error", requestId, error: string } // e.g. "not_authenticated", "busy", "purchase_failed"
```

An item is bought once. Buying an item the person already owns resolves `success` with `alreadyOwned: true` and charges nothing. Today the host handles a short balance inside its checkout (it offers a top-up), so `insufficient_balance` and `limit_exceeded` are defined by the protocol but not sent yet. Handle them anyway.

The promise **never rejects** on a payment outcome. It only rejects with `AppPaymentsError` on local failures.

## Top-ups and balance

```ts
const topUp = await requestTopUp({ suggestedUsd: "5" }); // success only if the balance grew
const { balanceUsd } = await getBalance(); // display only
```

`suggestedUsd` must be a decimal USD string (`"5"`, `"2.50"`, at most 6 decimals). The appstore currently keeps the balance private: `getBalance()` rejects with `not_permitted`, and the checkout shows the person their own balance.

## Reading entitlements and the catalog

```ts
if (await hasItem(7)) unlockPermanentSkin();
const owned = await getOwnedItems(); // e.g. [1, 4, 7]
const items = await getCatalog();
```

Queries default to a **10 s** timeout. Items bought with 0.x are still owned and show up here.

```ts
interface CatalogItem {
  contentId: number;
  title: string;
  description?: string | null;
  imageUrl?: string | null;
  priceUsd: string;       // decimal USD: "0.05"
  priceBaseUnits: string; // USDC base units (6 decimals): "50000"
}
```

## Error model

Calls reject only with `AppPaymentsError`, which has a `.code`:

| Code | Meaning |
|------|---------|
| `invalid_input` | bad `contentId`, option type, `suggestedUsd` or `timeoutMs` |
| `no_window` | not running in a browser environment |
| `no_parent` | not running inside an iframe with an appstore parent |
| `no_crypto` | `crypto.randomUUID` is unavailable |
| `timeout` | no answer within `timeoutMs` (an old host, or no appstore parent) |
| `not_authenticated` | the person is not signed in (queries) |
| `not_permitted` | the host chose not to answer (e.g. `getBalance`) |
| `fetch_failed` | the host could not load the data, or sent an unknown error |

## Testing with the mock host

`@elata-biosciences/app-payments/mock` is an in-memory host that speaks protocol v2, so tests and local dev can run every branch without an appstore:

```ts
import { createMockPaymentHost } from "@elata-biosciences/app-payments/mock";
import { requestPurchase, getOwnedItems } from "@elata-biosciences/app-payments";

const host = createMockPaymentHost({
  catalog: [{ contentId: 1, title: "Dark mode", priceUsd: "0.05", priceBaseUnits: "50000" }],
  owned: [],
  // optional: onPurchase, onTopUp, balanceUsd, queryError, latencyMs
});

await requestPurchase({ contentId: 1, window: host.window }); // success
await getOwnedItems({ window: host.window }); // [1]
```

Ship none of it in a real app.

## How it works

1. Generates a `requestId` via `crypto.randomUUID()`.
2. Posts `{ type: "elata:pay:<op>", v: 2, requestId, ... }` to `window.parent`.
3. Accepts only a `{ type: "elata:pay:<op>:result", v: 2, requestId }` reply whose `source` is that parent.
4. Resolves the promise and removes its listener and timer.

## Security model

- The app **cannot fabricate ownership**. The host grants it server-side after debiting credit; the app only reads it.
- The app **cannot read** card details, wallet keys, balances (unless the host chooses) or session tokens.
- The price the app sends is a **hint**; the host always prices from its own records.
- The host accepts messages only from the app's registered origin, replies to that exact origin, rate-limits requests and runs one purchase and one top-up at a time (a second gets `error: "busy"`). A replayed `requestId` returns the first result.

## Versioning

The package major version follows the wire protocol: 2.x speaks protocol v2. The 0.x line (protocol v1) is retired. See [CHANGELOG.md](./CHANGELOG.md) and [MIGRATION.md](./MIGRATION.md).
