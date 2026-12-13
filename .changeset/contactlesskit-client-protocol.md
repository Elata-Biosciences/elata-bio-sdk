---
"@elata-biosciences/contactlesskit": minor
---

Add the ContactlessKit client: typed `elata.camera/1` port messages (`state`, `guidance`, `live`, `beat`, `metric`, `features`, `reading`), a tolerant parser that ignores unknown messages, fields and enum values, and catalog types with a paged `catalog.list` reader. Only plain data crosses the port; metric ids and labels are read from the catalog at runtime.
