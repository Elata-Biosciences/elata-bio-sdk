# @elata-biosciences/app-sdk

The data layer for apps on the Elata platform: one package, with subpath
exports, that replaces `app-metrics`, `app-state`, `biosignal-session` and
`biosignal-analytics`.

**Status: in development.** `protocol`, the main API, `storage`, `score` and
`dev` are built; `sessions` and `analytics` are still empty. The package is marked
`private` so it cannot be published by accident. Apps should keep using the
existing packages until the first prerelease on the `next` dist-tag.

## Entry points

| Import | Job |
| --- | --- |
| `@elata-biosciences/app-sdk` | Main API: `connect()`, capability checks, sync status, app reports, standalone fallback |
| `@elata-biosciences/app-sdk/protocol` | Host-app contract, validators, protocol client, conformance suite |
| `@elata-biosciences/app-sdk/storage` | Typed collections over the host, or this browser when standalone |
| `@elata-biosciences/app-sdk/score` | Score registry and on-device computation (the host runs it) |
| `@elata-biosciences/app-sdk/sessions` | Session formats, recorder, source adapters |
| `@elata-biosciences/app-sdk/analytics` | Metric engine and registry (WASM, lazy-loaded) |
| `@elata-biosciences/app-sdk/dev` | Local dev host |

## Quick start

```ts
import { connect } from "@elata-biosciences/app-sdk";

const app = await connect({ manifest }); // manifest: your app's AppManifestV1
const notes = app.storage.collection<{ text: string }>("notes");
await notes.put("n1", { text: "hello" }); // same id again replaces it
for await (const note of notes.list()) console.log(note.id, note.data);

if (app.can("observations.report"))
  await app.observations.report([
    { id: "session-42", metricId: "affect.calm", value: 0.7,
      startUtcMs: start, endUtcMs: end, tzOffsetMinutes: -new Date().getTimezoneOffset() },
  ]);

app.sync.onChange((status) => render(status.state));
```

On the platform, `connect` captures the host's port and the host's copy of the
manifest governs. Outside it (`app.mode === "standalone"`), records stay in
this browser's `localStorage` (`standalone: "memory"` for this page only,
`false` to fail instead), sync is `unavailable` and reports are not stored.
The app never sees who the person is.

**Local development.** `app-sdk/dev` serves the protocol from memory with the
platform's rules:

```ts
import { connectDev, startDevHost } from "@elata-biosciences/app-sdk/dev";

const app = await connectDev({ manifest });             // tests, single-page demos
const host = await startDevHost({ manifest, frame });   // a host page framing the app
```

The dev host passes the same conformance suite as the platform broker, keeps
everything in memory and never syncs.

**Scores** (`app-sdk/score`) are registry definitions computed on the person's
device by the host: weighted contributors, each today's value against the
person's own baseline in one comparability group, withheld with a reason when
history is too short. App reports count only where a definition lists the app,
capped below full weight. `elataScoreDefinition()` is the Elata Score
(experimental).

## Protocol (v1)

`app-sdk/protocol` is the contract between an app in its sandboxed frame and
the host. The host imports it and implements the other side; nothing in it
holds keys or enforces policy.

**Handshake.** The host posts `{ kind: "__elata_app_init", protocol:
"elata.app", versions }` into the app frame with a `MessagePort` transferred
(`postAppInit`). The app captures the port once (`captureAppInitPort`) and
sends `hello` with the versions it speaks. The host settles the highest shared
version, independent of the npm version, and replies with the scopes and
collections the app's registered manifest grants, plus the sync state.

**Frames.**

```
request   { v, id, op, params }          (hello carries no v)
response  { id, ok: true, result }  |  { id, ok: false, error: { code, message? } }
event     { event: "sync.status" | "devices.state" | "devices.opened" | "devices.revoked", data }
```

| Op | Result |
| --- | --- |
| `hello` | `{ v, scopes, collections, reports?, sensors?, sync }`; a scope or sensor this client does not know is dropped, never an error |
| `records.put` | the stored `RecordV1` (an upsert on collection and id) |
| `records.get` | `{ record }`, null when missing |
| `records.list` | `{ records, cursor }`, oldest first, `since` and `limit` (max 500) |
| `records.delete` | `{ deleted }`; repeating it is safe |
| `records.clear` | `{}`; one collection only |
| `sync.status`, `sync.request` | `{ state: "unavailable" \| "off" \| "on" \| "locked" }` |
| `observations.report` | `{ accepted }`; 1 to 100 values for declared metrics |
| `devices.open` | `{ state: "prompt" \| "acquiring" }`; params `{ capability, metrics?, groups?, features?, intent?, durationS?, hints? }` (name `metrics`, `groups`, or both); never waits for the person |
| `catalog.list` | `{ metrics, features, nextCursor? }`; params `limit` (max 500) and `cursor` |

**Devices.** `app.devices` asks the host for a sensor and reads the catalog
that describes its metrics; a kit such as `contactlesskit` builds on it.
`devices.open` answers at once with `prompt` or `acquiring`. What happens next
arrives as events: `devices.state` (`running`, `paused`, `denied`,
`unavailable`, `stopped`; an unknown state arrives as a plain string),
`devices.opened` and `devices.revoked`. `devices.opened` carries a transferred
`MessagePort`: the client puts it next to `data` as `port`, drops the event if
the port is missing, and closes a port that arrives on any other frame. Events
that arrive before the app registers a listener (up to 32) are held and handed
to its first listener. An older host answers `unknown_op` to `devices.*`; the
client reports that as `capability_unsupported`. Outside the platform,
`app.devices` rejects with `capability_unsupported`. The host decides grants.
It refuses with `scope_denied` a sensor whose `<capability>.read` scope the
manifest lacks, and a group, feature or metric the manifest's `sensors` entry
does not declare.

`devices.opened` may carry `groups`, the grant groups the person granted on
that port, and `devices.revoked` may carry `groups`, the groups the person just
switched off. A missing `groups` means "not stated", never "none", and a
malformed list is dropped while the event is kept. `DEVICE_STATE_DETAILS` lists
the `detail` tokens hosts send today: `prompt_timeout` and `browser_blocked`
with `denied`, `in_use` and `capacity` with `unavailable`, and `user`,
`time_limit`, `hidden` and `spot_done` with `stopped`. The vocabulary is open:
keep a token you do not know and treat it like no detail.

The dev host (`connectDev`, `startDevHost`) speaks `elata.devices/1` on
`headband` and `body-sensor` ports and `elata.contactless/1` on the others,
states the granted groups on `devices.opened`, and `revoke(groups)` states the
groups switched off. List a capability in `devices.connectByClick` to make its
port wait the way a headband does after a page load: `devices.open` answers
`acquiring`, the app gets `devices.state` `acquiring`, and the port arrives
only when `target.connectDevice(appId, capability)` is called.

**Sensors.** An app asks for a sensor with a scope (`camera.read`,
`microphone.read`, `interaction.read`, `headband.read`, `body-sensor.read`)
and a manifest `sensors` entry: `{ capability, groups, features?, purpose }`.
`groups` are the catalog's grant groups, so an app that wants a whole group
names it and never lists its metrics; `features` are catalog feature kinds the
app wants as a live stream, asked apart from readings; `purpose` is the
sentence the person reads in the permission prompt. This package holds no
group or metric list: the host's catalog (`catalog.list`) is the only source,
and a metric the host adds to a group needs no change here or in an app. Each
sensor scope needs its entry and each entry its scope. The host may keep
groups to itself (diagnostics, for example): they are not in the catalog an app
sees and are never granted.

The five sensor scopes are reserved until the platform host serves each one,
so `validateManifest` rejects them by default. Pass `enableReserved` (a list of
scopes) to `validateManifest`, `startDevHost` or `connectDev` to build an app
against a sensor before then. The `hello` reply keeps a reserved scope a host
grants.

A `devices.opened` event reaches every `onEvent` listener with the same port. A
listener that does not own the port returns `false`; any other return value,
including nothing, means it took the port. The fan-out closes a port that no
listener is registered for or that every listener declined, so a listener
never closes a port another one may be reading.

**App reports.** With the `observations.report` scope, an app reports values
for the metrics its manifest declares under `reports` (`metricId`, `unit`).
Each value is `{ id, metricId, value, startUtcMs, endUtcMs?, tzOffsetMinutes,
quality?, confidence? }`. The host stores it as a `MetricObservationV1`
labeled `app-reported` under the app's own id (`appReportedObservation`); the
app cannot name a source or an app. Reporting the same `id` again replaces
the value.

**Records.** A record is `{ collection, id, dataClass, data }`. The app picks
the id, so a retried put cannot duplicate. `data` is plain JSON of at most
64 KiB. `dataClass` must be 1 (personal derived) or 2 (app data) and must match
the collection's declaration: raw signal stays on the device and scores come
from the score API, never through records. No record carries a
wallet, user id or pseudonym.

**Manifest** (`elata.app-manifest/v1`): protocol versions, scopes (`records`,
`sync.request`, `observations.report`, and one `<capability>.read` per sensor), collections (`name`, `dataClass`,
merge rule `append` or `lww`) and, with the report scope, `reports`; with a sensor scope, `sensors`. The host loads it from the app's registration; the app never sends it.

**Errors.** `invalid_message`, `protocol_mismatch`, `not_ready`, `unknown_op`,
`scope_denied`, `class_not_allowed`, `consent_required`, `sync_not_enabled`,
`not_found`, `payload_too_large`, `quota_exceeded`, `rate_limited`,
`storage_unavailable`, `not_supported`, `permission_denied`,
`permission_revoked`, `device_unavailable`, `capability_unsupported`,
`internal`. An error body may carry a short `detail` token (`prompt_timeout`,
`in_use`, `disabled`); the client exposes it as `ProtocolError.detail`.
`capability_unsupported` is for `devices.*` only; every other op answers
`not_supported`. Only `rate_limited`, `storage_unavailable` and `internal` are
retryable.

**Metric observations.** `MetricObservationV1` is extended: a null `value`
needs an `exclusionReason` (and a present value must not have one), and
`evidenceBasis` (a fixed vocabulary) and `measurementClass` are
required. Both accept `unknown`, for legacy data only;
`upgradeLegacyObservation` fills it in and never invents a withhold reason.

**Conformance.** `runProtocolConformance(target)` runs every case in
`PROTOCOL_CONFORMANCE_CASES` against a host and reports what passed and
failed. A host supplies `connect({ manifest, appId })`, which returns the app
end of a connection; see `src/protocol/__tests__/conformance.test.ts` for one
wired over a real `MessageChannel`. A host may also supply
`reportedObservations(appId)`, so the suite can check how reports were
labeled. The suite is proven both ways here: the dev host passes it, and
hosts each broken in one way fail the case for that rule.

Session and consented-summary ops arrive later. The
compatibility layer for live `app-metrics` and `app-state` bundles belongs to
the host.

## Layering

Imports inside the package go one way only:

```
protocol -> sessions, analytics -> storage, score -> main API -> dev
```

A file may import from its own layer or a strictly lower one. Layers of equal
rank (sessions and analytics, storage and score) do not import each other. The
layer is the first directory under `src/`; files directly in `src/` (or in
`src/main/`) are the main API. `pnpm lint` runs `scripts/check-layers.mjs`,
which fails on any other import, including imports of this package's own
subpaths and files in a directory that is not a known layer.

## Development

```bash
pnpm --dir packages/app-sdk test    # layering checker tests + Jest
pnpm --dir packages/app-sdk lint    # Biome + layering check
pnpm --dir packages/app-sdk build   # tsc, then checks every export loads as ESM
```
