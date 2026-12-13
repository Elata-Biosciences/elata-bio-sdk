---
"@elata-biosciences/app-sdk": minor
---

Add the sensor requests to the app protocol: `devices.open` and `catalog.list`, the `devices.state`, `devices.opened` and `devices.revoked` events, and the error codes `permission_denied`, `permission_revoked`, `device_unavailable` and `capability_unsupported` with an optional `detail` token. The protocol client delivers the port that comes with `devices.opened`, holds events that arrive before the first listener, and `app.devices` exposes it all. Additive: no protocol version bump.
