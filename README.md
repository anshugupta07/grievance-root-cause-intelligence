# Grievance Root-Cause Intelligence

Analytics layer for CM Helpline 181 that finds repeat grievance patterns, suggests likely service-delivery root causes and tracks preventive action. Aim: fewer repeat complaints, not just faster classification. Runs in shadow mode; all data in this repo is generated sample data.

## Run

- Copy `.env.example` to `.env`, replace the placeholder with your OpenAI API key, then run `npm start` and visit http://localhost:8080. The server requires Node 18+.
- Alternatively, set `OPENAI_API_KEY` in the server environment before starting. Environment variables override `.env`; the key is never put in browser code, served as a file, or committed.
- Tests: `npm test` (Node 18+, no additional runtime dependencies). Tests run separately from the website UI.
- Quality gates: `npm install`, then `npm run lint` and `npm run format`. `npm run build` writes one portable file to `dist/`.

## Structure

- `js/nlp.js`: pure logic (redaction, Hindi/English tokenising, taxonomy, near-duplicates, spike alerts, clustering, service-standard breaches, F1, CSV). No DOM access. Every threshold is in the frozen `CONFIG` object and every function has JSDoc types.
- `js/app.js`: rendering and officer feedback, split into small renderers. Uses text nodes only, never `innerHTML`.
- `tools/server.js`: same-origin complaint-analysis endpoint. Redacts input again on the server, calls the OpenAI Responses API with `store: false`, and does not persist complaints.
- `.env.example`: local server configuration template. The `.env` file is git-ignored; only `OPENAI_API_KEY` and `OPENAI_MODEL` are loaded from it.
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

The browser only calls this site's same-origin endpoint; the local server sends redacted complaint text to OpenAI for analysis. The app does not save submitted complaints, but OpenAI's API data policies apply. The API key must be set on the server and is never exposed to the browser. Serve `_headers` as real HTTP headers in production (adds `frame-ancestors 'none'`, which a meta tag cannot set). This is a local demo, not a public-ready endpoint; see `SECURITY.md`.

## Interface

Sticky navigation, complaint analysis, priority badges with weekly sparklines on each cluster, a "needs review / reviewed" filter, an active-filter chip, a chart with a data-table alternative, character counters, and a printable layout. Light and dark themes follow the system setting and can be toggled.

## Next steps for a real pilot

Replace `generate()` with a governed de-identified feed; add speech-to-text only with consent; replace keyword taxonomy with a trained model; agree baselines with the department before reading any change as impact.
