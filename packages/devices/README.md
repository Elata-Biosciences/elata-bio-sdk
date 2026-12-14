# @elata-biosciences/devices

Client for the headband and body-sensor ports that the Elata host gives to a
sandboxed app. The host owns the device: Elata's own page pairs it, decodes its
signal and sends the app derived values over a `MessagePort`. The app never
touches Bluetooth, and raw samples never reach it.

> Status: first prerelease surface, not a release target yet. The fields follow
> the device port design as written today, which is still a draft, so they may
> change before 1.0. The package name is not final.

## What is here

- `openDevice(app.devices, options)` and `createDevicesClient(app.devices)`,
  whose `open(options)` does the same: ask the host for a port and handle what
  it sends.
- Typed messages for protocol `elata.devices/1`: `state`, `metric` and
  `reading`. Their shapes are ContactlessKit's for the same types, read by the
  same shared readers (`@elata-biosciences/contactlesskit/core`).
- `parseDevicesMessage(data)`: a tolerant reader. It returns `null` for another
  protocol, any other `type`, or a missing or invalid required field. It never
  throws.
- `subscribeDevicesPort(port, handlers)` for a port you already hold.

## Usage

```ts
import { connect } from "@elata-biosciences/app-sdk";
import { createDevicesClient } from "@elata-biosciences/devices";

const app = await connect({ manifest });
const devices = createDevicesClient(app.devices);

const headband = await devices.open({
	capability: "headband",
	groups: ["headband.eeg"],
	intent: "monitor",
});
headband.on("metric", (m) => draw(m.metricId, m.channel, m.value, m.quality));
headband.on("reading", (r) => keep(r.observation));
headband.onDeviceState((s) => showHostState(s.state, s.code, s.detail));
await headband.ready; // rejects if the person denies or the device is unavailable
// later
headband.close();
```

### Manifest

The app's manifest needs the `headband.read` scope (or `body-sensor.read`) and a
`sensors` entry for that capability that declares the groups it asks for:

```ts
const manifest = {
	schema: "elata.app-manifest/v1",
	protocol: { versions: [1] },
	scopes: ["headband.read"],
	collections: [],
	sensors: [
		{
			capability: "headband",
			groups: ["headband.eeg"],
			purpose: "Show how calm your signal looks.",
		},
	],
};
```

`headband.read` and `body-sensor.read` are reserved scopes in app-sdk
(`RESERVED_SCOPES`): `validateManifest` rejects a manifest that asks for one
unless the host serves it. An Elata host that ships the device feature enables
the scope on its side; until it does, it answers `scope_denied`. To try the
kit against app-sdk's dev host, enable the scope there yourself:

```ts
import { connectDev } from "@elata-biosciences/app-sdk/dev";

const app = await connectDev({
	manifest,
	enableReserved: ["headband.read"],
	devices: { catalog, connectByClick: ["headband"] },
});
```

## How a session goes

- `open` calls `devices.open`, which answers at once with `prompt` (the host
  asks the person first) or `acquiring` (a grant exists). It never waits for
  the person.
- The port arrives later with `devices.opened`; handlers registered with `on`
  start receiving then, and `ready` resolves with the port's info (`portId`,
  `t0EpochMs`, `tzOffsetMinutes`, and `groups`, the groups granted on it, when
  the host says).
- `acquiring` can last a long time, and that is normal. The browser forgets a
  paired device on every page load, so after a reload the host keeps the grant
  but waits until the person clicks Connect in its own sheet. `ready` has no
  timeout; show your own "waiting for your headband" state from `deviceState`
  if you like.
- The host's refusals of the request itself reject `open` with the host's
  error: `scope_denied`, `permission_revoked`, and `capability_unsupported` on a
  browser that cannot connect a headband (anything but Chrome or Edge on a
  computer, or Chrome on Android) or when an admin turned the device off
  (detail `disabled`).
- Later refusals arrive as device states and reject `ready` if it has not
  resolved: `denied` (code `permission_denied`, detail `prompt_timeout` or
  `browser_blocked`) and `unavailable` (code `device_unavailable`).
- `stopped` closes the port. Its `detail` says why: `user`, `time_limit`,
  `hidden` or `spot_done`. A revocation closes the port too, and its device
  state carries the groups the person switched off; call `open` again for the
  groups still granted.
- If the host opens the capability again, the new port replaces the old one.
- `handle.observedAt(tMs, windowMs)` turns a message's time into the
  `observedAt` an observation needs; `null` without the port's clock fields.

## Rules the client follows

- **Derived values only.** The port carries `state`, `metric` and `reading`.
  Any other type is ignored, so a waveform or sample stream can never reach a
  handler, and no binary value is read. A `metric` value is a finite number,
  `null`, a boolean or a short label: a string longer than 256 characters
  (`MAX_METRIC_STRING_LENGTH`) drops the message.
- **Arguments.** `open` throws `DevicesError` with code `invalid_argument`,
  before asking the host, for a `capability` other than `headband` or
  `body-sensor`, and for `groups` or `metrics` given as an empty list.
- **Channels.** Band powers, alpha peak and signal quality arrive as `metric`
  messages under the catalog's ids with the electrode in `channel` (`af7`,
  `tp9`, ..., `tp_mean` for a mean). A channel is never part of `metricId`.
- **Time.** Every message carries `seq` and `tMs`. `tMs` is milliseconds on the
  host's monotonic clock, 0 when the port opened; a gap in `seq` means the host
  coalesced messages.
- **Evidence.** Every `metric` carries `evidence`; treat a status you do not
  know as not validated.
- **No id list.** Metric ids come from the host's catalog at runtime.
- **No device code.** The package has no Bluetooth, camera or DOM access; a
  test fails if one appears.

## Not here yet

- The Elata host side: the device service that pairs the headband, its sheet
  and the Sensors button rows.
- Catalog helpers for device metrics (ContactlessKit's `loadCatalog` reads the
  same catalog).
