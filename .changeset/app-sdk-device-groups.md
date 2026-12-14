---
"@elata-biosciences/app-sdk": minor
---

`devices.opened` and `devices.revoked` read an optional `groups` list (a malformed list is dropped, the event kept), and `DEVICE_STATE_DETAILS` lists the detail tokens (`browser_blocked`, `user`, `time_limit`, `hidden`, `spot_done`, ...). The dev host speaks `elata.devices/1` on headband and body-sensor ports, states granted and revoked groups, and `devices.connectByClick` with `target.connectDevice` simulates a port that waits for the person's click.
