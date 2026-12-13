# @elata-biosciences/contactlesskit

Client for the camera and microphone port that the Elata host gives to a
sandboxed app. The host owns the sensors. An app receives plain data over a
`MessagePort`: derived readings, never frames, pixels or audio samples.

> Status: first prerelease surface. The message and catalog fields follow the
> camera port design as written today (see "Wire format" below). That design is
> still a draft, so fields may change before 1.0.

## What is here

- Typed messages for protocol `elata.camera/1`: `state`, `guidance`, `live`,
  `beat`, `metric`, `features` and `reading`.
- `parseCameraMessage(data)`: a tolerant reader. It returns `null` for another
  protocol, an unknown `type`, or a known type with a missing or invalid
  required field. Unknown extra fields are dropped. It never throws.
- `subscribeCameraPort(port, handlers)`: delivers parsed messages to typed
  handlers and returns an unsubscribe function. A handler that throws does not
  stop the stream.
- Catalog types and `parseCatalogPage` for the host's paged `catalog.list`
  (`limit` and `cursor`, at most `MAX_CATALOG_LIMIT` entries per page).

## Rules the client follows

- **Plain data only.** No binary values cross the port. `features` carries at
  most `MAX_FEATURE_VALUES` entries, each a finite number or `null`.
- **Time.** `tMs` is on the host's clock and is 0 when the device session
  opened. `seq` starts at 1 per session; a gap means the host coalesced
  messages (`seqGap` counts them). Rates are maximums, so do not depend on an
  exact cadence.
- **Evidence.** Every `metric` carries `evidence` (`status`, `claimLevel`), and
  `features` and `reading` messages may. The host sets it. Treat values you do
  not know as "not validated".
- **No id list.** Metric ids, labels and feature kinds come from the catalog at
  runtime. This package holds none of them.

## Wire format

- `metric`: `{seq, metricId, metricVersion, tMs, windowMs, value | null,
  exclusionReason?, quality, coverage, confidence?, evidence}`. The window is
  `[tMs - windowMs, tMs]`. `value` is `null` for an excluded window.
- `features`: `{seq, kind, kindVersion, tMs, shape, data}`. `data` is flattened
  row-major over `shape`, so `data.length` is the product of `shape`. A `null`
  entry is a value that is absent. Class labels are not in the stream: read
  them from the catalog, keyed by `kind` and `kindVersion`.
- `guidance`: `seq` and `tMs` are optional.
- Catalog: a metric `unit` of `null` means dimensionless. A feature's `labels`
  are `{axis, names}[]`, one entry per axis that is a list of names.

## Usage

```ts
import { subscribeCameraPort } from "@elata-biosciences/contactlesskit";

const stop = subscribeCameraPort(port, {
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
