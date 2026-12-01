# Grievance Root-Cause Intelligence

Analytics layer for CM Helpline 181 that finds repeat grievance patterns, suggests likely service-delivery root causes and tracks preventive action. Aim: fewer repeat complaints, not just faster classification. Runs in shadow mode; all data in this repo is generated sample data.

## Run

- Run `npm start` and visit http://localhost:8080. The server requires Node 18+; complaint analysis works offline and needs no API key.
- Tests: `npm test` (Node 18+, no additional runtime dependencies). Tests run separately from the website UI.
- Quality gates: `npm install`, then `npm run verify` (lint, format, JSDoc type-check, tests, build). `npm run test:coverage` prints coverage. CI runs the same gates on Node 18/20/22 (`.github/workflows/ci.yml`).
- Quality gates detail: `npm run lint` and `npm run format`. `npm run build` writes one portable file to `dist/` with SHA-256 CSP hashes instead of `unsafe-inline`.

## GitHub Pages

Publish the repository root from **Settings → Pages**. The app and Hindi/English complaint analysis run entirely in the browser, so Pages does not need to run the optional Node server or an API. Asset paths are relative so the site also works under a repository subpath.

## Structure

- `js/nlp.js`: pure logic (redaction, Hindi/English complaint analysis and tokenising, taxonomy, near-duplicates, spike alerts, clustering, service-standard breaches, F1, CSV). No DOM access. Every threshold is in the frozen `CONFIG` object and every function has JSDoc types.
- `js/app.js`: rendering and officer feedback, split into small renderers. Uses text nodes only, never `innerHTML`.
- `tools/server.js`: optional local static server (in-memory cache, ETag/304) and analysis endpoint. The endpoint shares the browser's built-in classifier and does not contact third parties or persist complaints.
- `tools/build.js`: bundles the page into a single file.
- `eslint.config.js`, `.prettierrc`, `.editorconfig`: lint and format rules (complexity and function-length limits included).
- `css/styles.css`: theme tokens (light/dark), responsive layout, reduced-motion support.
- `tests/nlp.test.js`: unit tests for every pure function.

## How it maps to the brief

| Brief item                              | Where                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------ |
| Hindi/English NLP, taxonomy mapping     | `classify`, `TAX`                                                              |
| Duplicate / near-duplicate detection    | `jaccard`, repeat flag in `analyse`                                            |
| Geospatial view at suitable aggregation | district tiles, zone-level only                                                |
| Trend alerts                            | `isSpike`, weekly chart                                                        |
| Explainable summaries                   | cause, action, ranking reason and evidence per cluster                         |
| Officer feedback loop                   | accept / reject / close action, saved locally                                  |
| Resolution-quality signal               | reopen rate                                                                    |
| Service standards dataset               | per-service `sla` days; complaints beyond standard are counted per cluster     |
| Success measures                        | macro-F1, acceptance rate, repeat rate, action closure rate                    |
| Guardrails                              | redaction before analysis, no automated action, audit via evidence, CSV export |

## Security notes

Complaint analysis runs locally in the browser using built-in rules; no complaint text is sent to a server or third-party API, and submissions are not saved. Suggestions are keyword-based and require officer review. The optional development server binds only to `127.0.0.1`; it has no authentication and must not be exposed through a proxy or tunnel. On hosts that support it, serve `_headers` as real HTTP headers to enforce `frame-ancestors 'none'`, which a meta tag cannot set. See `SECURITY.md`.

## Interface

Sticky navigation, complaint analysis, priority badges with weekly sparklines on each cluster, a "needs review / reviewed" filter, an active-filter chip, a chart with a data-table alternative, character counters, and a printable layout. Light and dark themes follow the system setting and can be toggled.

## Next steps for a real pilot

Replace `generate()` with a governed de-identified feed; add speech-to-text only with consent; replace keyword taxonomy with a trained model; agree baselines with the department before reading any change as impact.
