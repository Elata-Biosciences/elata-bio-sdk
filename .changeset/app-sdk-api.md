---
"@elata-biosciences/app-sdk": minor
---

Add the app-facing API: `connect()` with capability checks, sync status and a
standalone fallback; `app-sdk/storage` (typed collections over the host or the
browser); app-reported values (`observations.report`, manifest `reports`,
conformance cases); `app-sdk/score` (score registry and on-device computation,
with the Elata Score definition); `app-sdk/dev` (an in-memory host that passes
the conformance suite, `connectDev`, `startDevHost`).
