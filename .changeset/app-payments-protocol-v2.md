---
"@elata-biosciences/app-payments": major
---

Speak payments protocol v2 (`elata:pay:*`, `v: 2`) and remove protocol v1 (`elata:iap:*`). The appstore no longer answers v1 requests: apps on 0.x get an `sdk_outdated` error and must update. See `MIGRATION.md`.

Purchases settle from the person's credit balance. `requestPurchase` takes `priceUsd` (was `priceUsdc`) and its success result has `alreadyOwned`, `receiptId` and `ownershipId` instead of `txHash`. New result statuses: `insufficient_balance` and `limit_exceeded`. `CatalogItem` has `priceUsd` (decimal) and `priceBaseUnits` (USDC base units) instead of `priceUsdc`.
