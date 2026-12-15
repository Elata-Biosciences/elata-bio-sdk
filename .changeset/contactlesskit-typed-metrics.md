---
"@elata-biosciences/contactlesskit": minor
---

Type the metric ids, grant groups and feature kinds from a table generated from the host's catalog (`ContactlessMetricId`, `ContactlessGroup`, `MetricIdsOf`, `metricInfo`, ...). Only entries the host may serve to apps are in it, so `openContactless` no longer type-checks an id or group the host keeps to itself, or one from the other sensor's port. Sessions add `onMetric(id)` and `onGroup(group)`, which deliver a typed `MetricReading` with unit, range and code label. `discoverReadings` adds `grantableGroups` and `grantableMetrics`. The new `./mock` entry drives app-sdk's dev host with made-up values for every group, and the README has one example app per group.
