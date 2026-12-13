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
- `metric`: `{seq, metricId, metricVersion, tMs, windowMs, value | null,
  exclusionReason?, quality, coverage, confidence?, evidence}`. The window is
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

```ts
import { subscribeContactlessPort } from "@elata-biosciences/contactlesskit";

const stop = subscribeContactlessPort(port, "camera", {
	live: (m) => render(m.heartRate, m.quality),
	beat: (m) => pulse(m.ibiMs),
	metric: (m) => show(m.metricId, m.value),
});
// later
stop();
```

`reading` carries the committed observation as `unknown` until the app SDK
types are available.

## Not here yet

Opening a device session (`devices.open`) and requesting the catalog need the
app SDK transport and are added with it.
