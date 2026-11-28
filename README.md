# Nafitha · نافذة

Free bilingual (Arabic/English) medical image viewer for learning: DICOM, PNG and JPEG, processed entirely in your browser. Demo version. For learning only, not for diagnosis.

## Run locally

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000 (opening index.html directly from disk will not work).

## Change name, feedback email, demo label

Edit `config.js`.

## Deploy

Static site: GitHub Pages (Settings > Pages > Deploy from branch `main`, root).

## Samples

All samples are synthetic phantoms made by `tools/make_samples.py`, not patient data.

## Tests

- `node tests/parser.test.mjs <fixtures-dir>`
- `node tests/e2e.cjs http://127.0.0.1:8765/`
