---
"@elata-biosciences/contactlesskit": minor
---

Add the `./core` entry: the readers for `state`, `metric` and `reading` and the device session, shared with the devices kit. `openContactless` now runs on it, unchanged in behaviour. A `metric` may carry `channel`; `ready` and `port` carry the granted `groups`, and a `revoked` device state the switched-off `groups`, when the host states them.
