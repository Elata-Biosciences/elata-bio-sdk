# Using IAP In A Browser App

How to add in-app purchases to an app that runs in the Elata appstore, using
`@elata-biosciences/app-payments` 2.x. Your app runs in a sandboxed iframe with
no wallet or session access. It talks to the appstore host over `postMessage`
(payments protocol v2, `elata:pay:*`), and this package wraps that protocol.

> **Upgrading from 0.x?** The appstore no longer answers the 0.x protocol
> (`elata:iap:*`): those apps get an `sdk_outdated` error. Follow
> [MIGRATION.md](../../packages/app-payments/MIGRATION.md).

## Install

```bash
pnpm add @elata-biosciences/app-payments@^2
npm install @elata-biosciences/app-payments@^2
```

## What `app-payments` Gives You

- `requestPurchase()`: buy one item from the person's credit balance; the host opens its checkout
- `requestTopUp()`: open the host's top-up UI
- `getBalance()`: the balance, for display (the appstore currently answers `not_permitted`)
- `getOwnedItems()`: every `contentId` the person owns in this app
- `hasItem(contentId)`: ownership of a single item
- `getCatalog()`: the app's active items with host prices
- `AppPaymentsError`: thrown for local and host failures (`.code`)
- `@elata-biosciences/app-payments/mock`: `createMockPaymentHost` for tests and local dev

The host owns the checkout, the balance and the ownership records. Your app
declares intent and reads results.

## The Two Rules People Get Wrong

1. **Gate the UI on ownership.** Before showing a "Buy" button, ask the host
   what the person already owns. Owned items show "Use", unowned show "Buy".
2. **Branch on `result.status`.** `success` with `alreadyOwned: true` means the
   person already had the item and nothing was charged: apply the benefit
   anyway.

## Minimal Integration

```ts
import {
  getCatalog,
  getOwnedItems,
  requestPurchase,
  AppPaymentsError,
} from "@elata-biosciences/app-payments";

const [items, owned] = await Promise.all([getCatalog(), getOwnedItems()]);
const ownedSet = new Set(owned);

async function buy(item) {
  try {
    const result = await requestPurchase({
      contentId: item.contentId,
      title: item.title,
      priceUsd: item.priceUsd, // display hint
    });
    if (result.status === "success") {
      ownedSet.add(item.contentId);
      applyBenefit(item.contentId); // your app decides what owning it does
    } else if (result.status !== "cancelled") {
      showError(result.status === "error" ? result.error : result.status);
    }
  } catch (err) {
    showError(err instanceof AppPaymentsError ? `${err.code}: ${err.message}` : String(err));
  }
}

// On startup, re-derive ownership and re-apply: the host is the source of truth.
for (const id of owned) applyBenefit(id);
```

## Typical Integration Flow

1. On mount, call `getCatalog()` and `getOwnedItems()`.
2. Render owned items as "Use", unowned as "Buy".
3. On Buy, call `requestPurchase()` and handle every result status.
4. On `success`, grant the effect immediately and re-render.
5. On reload, re-read ownership and re-apply. Don't trust local state alone.

## Price Units

`CatalogItem.priceUsd` is a decimal USD string (`"0.05"`), ready to show.
`CatalogItem.priceBaseUnits` is the same price in USDC base units (6 decimals,
`"50000"`). The `priceUsd` you pass to `requestPurchase` is a display hint the
host ignores for charging.

## Testing Without The Appstore

```ts
import { createMockPaymentHost } from "@elata-biosciences/app-payments/mock";

const host = createMockPaymentHost({
  catalog: [{ contentId: 1, title: "Dark mode", priceUsd: "0.05", priceBaseUnits: "50000" }],
});
await requestPurchase({ contentId: 1, window: host.window });
```

Pass `onPurchase` / `onTopUp` to script outcomes (cancel, error,
`insufficient_balance`), `queryError: "not_authenticated"` to test a signed-out
person, and `balanceUsd` to let `getBalance` answer.

## Common Gotchas

- **`no_parent` thrown:** you're not inside an appstore iframe. Run it
  embedded, or pass `window: host.window` from the mock host for local dev.
- **`sdk_outdated` errors:** the app still ships 0.x. Update to 2.x and upload a
  new release.
- **`getBalance` rejects `not_permitted`:** expected. The appstore keeps the
  balance private and shows it inside its own checkout.
- **One item, one purchase:** you cannot build a "spend each run" consumable on
  one `contentId`.

## Version Guidance

Use `@elata-biosciences/app-payments` `^2`. The package major version follows the
wire protocol (2.x speaks v2). 0.x is retired.

## Next Steps

- For the full API, see [packages/app-payments/README.md](../../packages/app-payments/README.md).
- For host details, see `IAP_SDK_INTEGRATION.md` in the appstore repo.
- [examples/iap-demo](../../examples/iap-demo) still pins 0.3.0 and runs only
  against its built-in mock; it moves to 2.x once 2.0.0 is on npm.
