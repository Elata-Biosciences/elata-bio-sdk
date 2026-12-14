---
"@elata-biosciences/eeg-web-ble": patch
"@elata-biosciences/ppg-web": patch
---

Fix peer dependency ranges that no published version could satisfy, which made npm 7+ fail with ETARGET/ERESOLVE. `eeg-web-ble` now peers on `@elata-biosciences/eeg-web@>=0.12.0 <1.0.0`; `ppg-web` now peers on `eeg-web@>=0.12.0 <1.0.0`, `eeg-web-ble@>=0.12.0 <1.0.0` and `rppg-web@>=0.14.0 <1.0.0`. The ranges are bounded below the next major so that a new minor of a sibling package does not force a major bump of these packages.
