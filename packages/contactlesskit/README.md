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
- **Typed ids, run-time grants.** The metric ids, groups and feature kinds an
  app may ask for are typed from the host's catalog (see "Typed metrics").
  What the host actually serves to an app is still read at run time from
  `catalog.list`, and a metric newer than this package still arrives on
  `on("metric", ...)`.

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

## Typed metrics

The package carries a table generated from the metric catalog the Elata host
serves (`src/generated-metrics.ts`): every metric, grant group and feature kind
the host may serve to an app, with its sensor, unit, version, range (when one
is defined), code labels and whether production serves it today. It holds
427 metrics in 11 groups; 181 are served by default.

Only entries the host may serve to apps are in the table. Metrics the host
keeps to itself, never serves, or does not serve yet are not, so they are not
part of the types and cannot be asked for through them:

```ts
openContactless(app.devices, { capability: "camera", groups: ["camera.heart"] }); // ok
openContactless(app.devices, { capability: "camera", metrics: ["rppg.pulse_rate_bpm"] }); // ok
openContactless(app.devices, { capability: "camera", groups: ["microphone.voice"] }); // type error: wrong port
openContactless(app.devices, { capability: "camera", metrics: [someString] }); // type error: not a known id
```

Types: `ContactlessMetricId`, `ContactlessGroup`, `ContactlessFeatureKind`,
`GroupsOf<"camera">`, `MetricIdsOf<"camera.heart">`, `MetricIdsFor<"microphone">`,
`MetricInfo<Id>` and `MetricReading<Id>`. Helpers: `metricInfo(id)`,
`metricIdsOf(group)`, `contactlessGroups(capability?)`, `capabilityOf(group)`,
and the `isContactless...` guards for strings read at run time.

`servedByDefault: false` means the metric is defined but production does not
serve it yet. The mock host serves it either way, so an app can be built
against it; at run time `discoverReadings` tells the app what it really gets.

### Groups and what needs a grant

Every group needs three things: the sensor's scope in the manifest
(`camera.read` or `microphone.read`), a manifest `sensors` entry for that
sensor that lists the group with a `purpose`, and the person's grant when the
app opens the port. The host asks the person once per group. A group the
manifest does not declare is refused with `scope_denied`.

| Group | Sensor | What it holds | Metrics | Served today | Example |
| --- | --- | --- | --- | --- | --- |
| `camera.body` | camera | posture and movement, sit-to-stand | 35 | 5 | [camera-body.ts](examples/camera-body.ts) |
| `camera.expression` | camera | apparent facial expression and its intensity | 117 | 5 | [camera-expression.ts](examples/camera-expression.ts) |
| `camera.face_behaviour` | camera | head nods and shakes, blinks, eye opening, gaze | 41 | 0 | [camera-face-behaviour.ts](examples/camera-face-behaviour.ts) |
| `camera.heart` | camera | pulse, pulse-rate variability, breathing rate | 51 | 41 | [camera-heart.ts](examples/camera-heart.ts) |
| `camera.quality` | camera | frame rate, timing, light and framing of the capture | 46 | 32 | [camera-quality.ts](examples/camera-quality.ts) |
| `camera.scene` | camera | objects in view (not people) | 26 | 0 | [camera-scene.ts](examples/camera-scene.ts) |
| `microphone.quality` | microphone | clipping, noise floor, recording quality | 14 | 14 | [microphone-quality.ts](examples/microphone-quality.ts) |
| `microphone.sounds` | microphone | sound events: cough, breathing, top classes | 20 | 20 | [microphone-sounds.ts](examples/microphone-sounds.ts) |
| `microphone.speech_timing` | microphone | speaking time, pauses, utterance lengths | 15 | 15 | [microphone-speech-timing.ts](examples/microphone-speech-timing.ts) |
| `microphone.vocal_mood` | microphone | apparent vocal mood | 13 | 2 | [microphone-vocal-mood.ts](examples/microphone-vocal-mood.ts) |
| `microphone.voice` | microphone | pitch, loudness, voice quality | 49 | 47 | [microphone-voice.ts](examples/microphone-voice.ts) |

Each example is a minimal app for one group: its manifest `sensors` entry and
a `start(app, show)` that opens the port and shows values. Every example
compiles against these types and runs on the mock host in the package tests.

### Typed subscriptions

```ts
const camera = await openContactless(app.devices, {
	capability: "camera",
	groups: ["camera.heart", "camera.body"],
});
camera.onMetric("rppg.pulse_rate_bpm", (r) => {
	// r.metricId is "rppg.pulse_rate_bpm", r.group is "camera.heart"
	if (r.value !== null) render(r.value, r.unit, r.quality, r.confidence);
});
camera.onGroup("camera.body", (r) => {
	// every metric of the group; a code metric carries its name in r.label
	log(r.metricId, r.label ?? r.value);
});
```

A `MetricReading` is `{metricId, metricVersion, group, unit, value, label?,
range?, quality, coverage, confidence?, windowMs, tMs, seq, channel?,
exclusionReason?, evidence}`. It is built on the client from a `metric`
message and the table; nothing changes on the wire. `value` is never clamped to
`range`. `onMetric` and `onGroup` throw `invalid_argument` for an id or group
the session did not ask for, and values arrive only for what the person
granted.

### Test without a camera or microphone

`@elata-biosciences/contactlesskit/mock` drives app-sdk's dev host with made-up
values for every group:

```ts
import { connectDev } from "@elata-biosciences/app-sdk/dev";
import { mockContactless, mockSensors } from "@elata-biosciences/contactlesskit/mock";

const mock = mockContactless(); // { productionOnly: true } serves only what production serves
const app = await connectDev({
	manifest: { ...manifest, sensors: mockSensors(["camera.heart"]) },
	enableReserved: ["camera.read", "microphone.read"],
	devices: mock.devices,
});
// open ports and subscribe exactly as on the platform
```

The mock serves the table as the catalog, grants what the manifest declares,
and on every open port sends one `metric` per granted metric each
`intervalMs` (default 1000), plus `live` and `beat` when `camera.heart` is
granted. Values move slowly inside each metric's range and mean nothing about
a person. In tests pass `autoplay: false` and call `mock.tick()`; `values`
fixes a metric's value; `mock.stop()` ends every port.

### Refreshing the table (maintainers)

The table is generated, never edited. From a checkout of the host:

```sh
node packages/contactlesskit/scripts/generate-metrics.mjs \
  --catalog <host checkout>/src/lib/contactless-host/catalog.generated.ts \
  [--ranges ranges.json] [--check]
```

It keeps only entries for apps and only the fields listed above. `--check`
fails when the committed table is stale.

## Usage

Inside the Elata host, open a port through the app SDK's device channel
(`app.devices`, from `@elata-biosciences/app-sdk`):

```ts
import { connect } from "@elata-biosciences/app-sdk";
import {
	discoverReadings,
	openContactless,
} from "@elata-biosciences/contactlesskit";

const app = await connect({ manifest });

const readings = await discoverReadings(app.catalog);

const camera = await openContactless(app.devices, {
	capability: "camera",
	// Whole grant groups, so a metric the host adds to a group needs no change
	// in the app. `grantableGroups` keeps the served groups this package types;
	// `metrics: [...]` names single ids instead (or as well).
	groups: readings.grantableGroups("camera"),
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
  `groups` and `metrics` are typed, so pass the ids of the table, or narrow
  catalog strings with `isContactlessGroup` and `isContactlessMetricId` first.
- `discoverReadings(app.catalog)` loads the catalog the host serves this app (already filtered by its grant) and returns a lookup: `has(id)`, `metric(id)`, `capabilities()`, `metricIds(capability)`, `groupNames(capability)`, and the typed `grantableGroups(capability)` and `grantableMetrics(capability)`, which keep only what this package's types know. `app.catalog.list()` in app-sdk is the one-page call underneath; `loadCatalog` also still takes `app.devices`.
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

- `range` in the host's `catalog.list` entries. The table's ranges come from
  the host's metric definitions today; once the host serves `range`, the
  generator reads it from the catalog.
- The Elata host side of `devices.open` (grants, the capture sheet).
- The rPPG engine, camera capture and pulse guide move into the host; this
  package only carries what they produce.
