# Security notes

| Threat                                   | Control                                                                                                          | Where                                 |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Script injection through complaint text  | Text is inserted only as text nodes; `innerHTML` is never used; strict CSP blocks inline and third-party scripts | `js/app.js`, `index.html`, `_headers` |
| Leaking personal data                    | Phone, ID (Aadhaar/PAN-style) and email are redacted before analysis, including Devanagari and full-width digits | `sanitize`, `redact` in `js/nlp.js`   |
| Exposing the OpenAI API key              | Key is read only from the server environment and is never sent to the browser                                    | `tools/server.js`                     |
| Serving local configuration              | `.env` is ignored by Git and dotfiles are not served by the static server                                        | `.gitignore`, `tools/server.js`       |
| Unintended complaint retention           | The app does not persist complaint text; OpenAI receives redacted text with `store: false`                       | `tools/server.js`                     |
| Text spoofing                            | Bidi override and control characters are removed; length capped at 600 characters                                | `sanitize`                            |
| Tampered browser storage                 | Stored reviews are rebuilt from a whitelist of known cluster keys and valid values                               | `sanitizeFeedback`                    |
| Spreadsheet formula injection in exports | Cells starting with `=`, `+`, `-`, `@` are prefixed with `'`                                                     | `csvCell`                             |
| Unintended third-party requests          | Browser requests are same-origin only; only the server calls OpenAI for explicit complaint analysis              | CSP, `_headers`, `tools/server.js`    |
| Clickjacking                             | `frame-ancestors 'none'` (send `_headers` as real HTTP headers; a meta tag cannot set it)                        | `_headers`                            |
| Misuse of outputs                        | Suggestions only; officer accepts or rejects; no automated action                                                | UI, README                            |

Not covered: authentication, role-based access, durable storage and server-side audit logging. This local demo binds to loopback by default; do not expose it publicly without access control, abuse protection and a data protection review. OpenAI's API data policies still apply to submitted text.
