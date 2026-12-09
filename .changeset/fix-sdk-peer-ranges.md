---
"@elata-biosciences/eeg-web-ble": patch
"@elata-biosciences/ppg-web": patch
---

Fix peer dependency ranges that no published version could satisfy, which made npm 7+ fail with ETARGET/ERESOLVE. `eeg-web-ble` now peers on `@elata-biosciences/eeg-web@^0.12.0`; `ppg-web` now peers on `eeg-web@^0.12.0`, `eeg-web-ble@^0.12.0` and `rppg-web@^0.14.0`.
