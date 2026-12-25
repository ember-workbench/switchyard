---
'@switchyard-ts/cli': patch
---

Fixes in the CLI and the page of a design:

- The Vite plugin and `render` refuse a format that they do not know. Before, `?switchyard=png` gave a module with the text `undefined`.
- The page logs an event that sends other events, with what each one did. Before, the page stopped with a `TypeError`.
- The check of a tour names the machine when it has no regions.
- The filter of a livery logo removes more forms of script.
