---
"@elata-biosciences/contactlesskit": minor
---

Add the ContactlessKit client: typed `elata.contactless/1` port messages for the camera port (`state`, `guidance`, `live`, `beat`, `metric`, `features`, `reading`) and the microphone port (`state`, `metric`, `features`, `reading`), each with required `seq` and `tMs`, a tolerant parser that ignores unknown messages, fields and enum values, and catalog types with a required `capability` and a paged `catalog.list` reader. Only plain data crosses the port; metric ids and labels are read from the catalog at runtime.
