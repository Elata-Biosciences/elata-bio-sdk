# @elata-biosciences/contactlesskit

Client for the camera and microphone ports that the Elata host gives to a
sandboxed app. The host owns the sensors. An app receives plain data over a
`MessagePort`: derived readings, never frames, pixels or audio samples.

> Status: first prerelease surface. The message and catalog fields follow the
> contactless port design as written today (see "Wire format" below). That
> design is still a draft, so fields may change before 1.0.

## What is here

- Typed messages for protocol `elata.contactless/1`: `state`, `guidance`,
  `live`, `beat`, `metric`, `features` and `reading`. The camera port and the
  microphone port speak this one protocol.
- `parseContactlessMessage(data, capability?)`: a tolerant reader. It returns
  `null` for another protocol, an unknown `type`, a type that does not belong
  on the port, or a known type with a missing or invalid required field.
  Unknown extra fields are dropped. It never throws.
- `subscribeContactlessPort(port, capability, handlers)`: delivers parsed
  messages to typed handlers and returns an unsubscribe function. A handler
  that throws does not stop the stream.
- Catalog types and `parseCatalogPage` for the host's paged `catalog.list`
  (`limit` and `cursor`, at most `MAX_CATALOG_LIMIT` entries per page).

## Ports

| Port | Message types |
| --- | --- |
| camera | `state`, `guidance`, `live`, `beat`, `metric`, `features`, `reading` |
| microphone | `state`, `metric`, `features`, `reading` |

The microphone port has no `guidance`, `live` or `beat`: the host draws
microphone guidance itself. A type that does not belong on a port is ignored,
never an error. On the microphone port `features` carries only the kinds in
`MICROPHONE_FEATURE_KINDS` (`audio.event_topk`); any other kind is dropped.

## Rules the client follows

- **Plain data only.** No binary values cross a port, and there are no audio
  samples, spectra, speech content or images. `features` carries at most
  `MAX_FEATURE_VALUES` entries, each a finite number or `null`. The package has
  no camera or microphone engine: the host does the sensing and sends derived
  metrics only.
- **Time.** Every message carries `seq` and `tMs`; a message without either is
  invalid. `tMs` is milliseconds on the host's monotonic clock, 0 when the
  device session opened. `seq` is one counter per port, starting at 1 and
  assigned when the host produces the message, so a gap means the host
  coalesced messages (`seqGap` counts them). Rates are maximums, so do not
  depend on an exact cadence.
- **Evidence.** Every `metric` carries `evidence` (`status`, `claimLevel`), and
  `features` and `reading` messages may. The host sets it. Treat values you do
  not know as "not validated".
- **No id list.** Metric ids, labels and feature kinds come from the catalog at
  runtime. This package holds none of them.

## Wire format

- `state`: `{seq, tMs, state}`. The state vocabulary is open.
- `metric`: `{seq, metricId, metricVersion, channel?, tMs, windowMs,
  value | null, exclusionReason?, quality, coverage, confidence?, evidence}`. The window is
  `[tMs - windowMs, tMs]`. `value` is `null` for an excluded window.
- `features`: `{seq, kind, kindVersion, tMs, shape, data}`. `data` is flattened
  row-major over `shape`, so `data.length` is the product of `shape`. A `null`
  entry is a value that is absent. Class labels are not in the stream: read
  them from the catalog, keyed by `kind` and `kindVersion`.
- `guidance`: `{seq, tMs, framingCode, motionCode, faceBox, light, stall}`.
- Catalog: every metric and feature kind has a `capability` (`camera` or
  `microphone` today; an open string). An app reads it to know which port to
  open; do not infer it from an id or a group name. A metric `unit` of `null`
  means dimensionless. A feature's `labels` are `{axis, names}[]`, one entry
  per axis that is a list of names.

## Usage

Inside the Elata host, open a port through the app SDK's device channel
(`app.devices`, from `@elata-biosciences/app-sdk`):

```ts
import { connect } from "@elata-biosciences/app-sdk";
import {
	groupCatalog,
	loadCatalog,
	openContactless,
} from "@elata-biosciences/contactlesskit";

const app = await connect({ manifest });
const catalog = await loadCatalog(app.devices, { capability: "camera" });

const camera = await openContactless(app.devices, {
	capability: "camera",
	// Whole grant groups from the catalog, so no metric is named here and a metric
	// the host adds to a group needs no change in the app. `metrics: [...]` names
	// single catalog ids instead (or as well).
	groups: groupCatalog(catalog)
		.filter((g) => g.capability === "camera")
		.map((g) => g.group),
	// features: ["face.blendshapes"], // a live feature stream, asked apart
	// intent: "monitor", durationS: 600,
});
camera.on("live", (m) => render(m.heartRate, m.quality));
camera.on("beat", (m) => pulse(m.ibiMs));
camera.onDeviceState((s) => showHostState(s.state, s.code, s.detail));
await camera.ready; // rejects if the person denies or the device is unavailable
// later
camera.close();
```

- `openContactless` calls `devices.open`, which answers at once and never waits
  for the person. The port arrives later with the `devices.opened` event; handlers
  registered with `on` start receiving then. `ready` resolves with the port's
  info (`portId`, `t0EpochMs`, `tzOffsetMinutes`) or rejects with a
  `ContactlessError` carrying the host's `code` and `detail`.
- A refusal of the request itself (`scope_denied`, `permission_revoked`,
  `capability_unsupported`) rejects `openContactless` with the host's error.
- If the host opens the capability again, the new port replaces the old one.
- `session.observedAt(tMs, windowMs)` turns a message's time into the
  `observedAt` an observation needs. It is `null` when the host did not send the
  port's clock fields.
- The groups an app may ask for are the ones its manifest `sensors` entry
  declares (see app-sdk); the host answers `scope_denied` for any other group,
  feature or metric. `groupCatalog` sorts a loaded catalog into its groups.
- `discoverReadings(app.catalog)` loads the catalog the host serves this app (already filtered by its grant) and returns a lookup: `has(id)`, `metric(id)`, `capabilities()`, `metricIds(capability)`, `groupNames(capability)`. `app.catalog.list()` in app-sdk is the one-page call underneath; `loadCatalog` also still takes `app.devices`.
- `loadCatalog` reads every catalog page. It rejects a page that is not a
  catalog page and a cursor the host repeats.
- `reading.observation` is typed as app-sdk's `MetricObservationV1` (type only;
  this package imports no app-sdk code). The parser checks the schema, the ids
  and that `value` is a number or `null`. Run app-sdk's
  `validateMetricObservation` before you store one.

If you already hold a port, `subscribeContactlessPort(port, capability,
handlers)` delivers its messages the same way.

`ready` and `port` also carry `groups`, the grant groups the host states it
granted on the port, and a `revoked` device state carries the groups the person
switched off, when the host says. A `metric` may carry `channel`, the sensor
channel the value is for; a channel is never part of `metricId`.

### Shared port core (`@elata-biosciences/contactlesskit/core`)

The readers for `state`, `metric` and `reading` and the device session that
`openContactless` is built on. The devices kit (`@elata-biosciences/devices`,
headband and body-sensor ports) uses the same entry, so a rule about those
messages or about opening a port is written once. Apps import the package root
instead.

### Outside the Elata host

An app in a frame served by a page that runs the standalone host waits for the
port with `receiveStandalonePort({ target, hostOrigin })`. `hostOrigin` is
required, and a message from any other origin is ignored.

### Host side (`@elata-biosciences/contactlesskit/host`)

For the page that owns the sensors. The engine and camera stay in the host;
this entry holds only the plain-data side.

- `messagesFromEngineWindow(window)` turns one rPPG engine window (rate,
  RMSSD in ms, quality, confidence, warm-up, new inter-beat intervals) into a
  `live` message and one `beat` per plausible interval. `engineWindowFromMetrics`
  reads the engine's `Metrics`. Heart rate and HRV go out as `live` and `beat`,
  never as `metric`. `readingTier` is the engine tier as a decimal string
  (`"none"` without one), a provisional vocabulary.
- `createPortSender({ sink, capability, clock })` stamps `proto`, `seq` and
  `tMs`, checks each message against the protocol and posts it; a message that
  fails the check is not posted, and fields the protocol does not name are
  dropped.
- `handPortToFrame(frame, port, { targetOrigin })` posts the port to an app
  frame. `targetOrigin` is required; `"*"` and anything that is not an origin
  throw.

## Not here yet

- The Elata host side of `devices.open` (grants, the capture sheet).
- The rPPG engine, camera capture and pulse guide move into the host; this
  package only carries what they produce.
