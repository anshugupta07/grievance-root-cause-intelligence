# Security notes

| Threat                                   | Control                                                                                                          | Where                                 |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Script injection through complaint text  | Text is inserted only as text nodes; `innerHTML` is never used; strict CSP blocks inline and third-party scripts | `js/app.js`, `index.html`, `_headers` |
| Leaking personal data                    | Phone, ID (Aadhaar/PAN-style) and email are redacted before analysis, including Devanagari and full-width digits | `sanitize`, `redact` in `js/nlp.js`   |
| Serving local configuration              | Dotfiles are not served by the static server                                                                     | `tools/server.js`                     |
| Unintended complaint retention           | The app analyzes redacted text in-process and does not persist or send it to a third party                       | `tools/server.js`                     |
| Text spoofing                            | Bidi override and control characters are removed; length capped at 600 characters                                | `sanitize`                            |
| Tampered browser storage                 | Stored reviews are rebuilt from a whitelist of known cluster keys and valid values                               | `sanitizeFeedback`                    |
| Spreadsheet formula injection in exports | Cells starting with `=`, `+`, `-`, `@` are prefixed with `'`                                                     | `csvCell`                             |
| Unintended third-party requests          | Complaint analysis uses local rules and makes no third-party requests                                            | CSP, `_headers`, `tools/server.js`    |
| Clickjacking                             | `frame-ancestors 'none'` (send `_headers` as real HTTP headers; a meta tag cannot set it)                        | `_headers`                            |
| Misuse of outputs                        | Suggestions only; officer accepts or rejects; no automated action                                                | UI, README                            |

Not covered: authentication, role-based access, durable storage and server-side audit logging. This local demo binds to loopback by default; do not expose it publicly without access control, abuse protection and a data protection review. The built-in classifier is keyword-based and its suggestions must be reviewed by an officer.
