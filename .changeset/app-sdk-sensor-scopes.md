---
"@elata-biosciences/app-sdk": minor
---

Add the sensor scopes (`camera.read`, `microphone.read`, `interaction.read`, `headband.read`, `body-sensor.read`), reserved until a host serves them (`enableReserved` on `validateManifest`, `startDevHost` and `connectDev` turns them on), and the manifest `sensors` entry (`capability`, `groups`, `features`, `purpose`). `devices.open` takes whole catalog groups, feature kinds, an intent, a duration and hints, with `metrics` now optional. The `hello` reply carries the granted `sensors` and drops a scope or sensor this client does not know instead of failing, so a host can add one without breaking installed apps. `interaction` joins the observation source kinds. The dev host simulates `devices.open` and `catalog.list` for a catalog you give it. A device event listener returns `false` to decline a port it does not own; the fan-out closes a port every listener declined. Additive: no protocol version bump.
