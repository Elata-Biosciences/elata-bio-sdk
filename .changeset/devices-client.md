---
"@elata-biosciences/devices": minor
---

Add `@elata-biosciences/devices`, the client for the host-owned headband and body-sensor ports (`elata.devices/1`). `openDevice` and `createDevicesClient(app.devices).open` call `devices.open` and return a handle with `on("state" | "metric" | "reading")`, device states, `ready` (no timeout, so a long `acquiring` while the person reconnects is normal) and `close`. The port carries derived values only, with the electrode in `metric.channel`; any other message type is ignored. No Bluetooth access in the package.
