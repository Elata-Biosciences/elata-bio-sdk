---
"@elata-biosciences/create-elata-demo": patch
---

Ship the fallback `@elata-biosciences/app-metrics` version in the published package, so `create-elata-demo` no longer exits with "Missing packaged SDK version metadata" when run from npm. Templates now build with an ES2022 target instead of `vite-plugin-top-level-await`, whose production builds fail with `@swc/core` 1.16 or later.
