---
"@elata-biosciences/contactlesskit": minor
---

Open ports through the app SDK: `openContactless` calls `devices.open` and hands the port from `devices.opened` to typed handlers, with device states, port swaps and revocation; `loadCatalog` reads the whole `catalog.list`; `observedAtFor` turns port time into `observedAt`. `reading.observation` is now typed as `MetricObservationV1` from app-sdk (types only; app-sdk is an optional peer dependency) and the parser checks its schema, ids and value. Add the `./host` entry: `messagesFromEngineWindow` (heart rate and HRV as `live` and `beat`), `createPortSender` and `handPortToFrame`, which requires an explicit `targetOrigin`. Add `receiveStandalonePort` for apps framed by a standalone host.
