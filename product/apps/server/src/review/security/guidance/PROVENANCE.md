# Guidance provenance

## Original material

`method.md` is original product guidance.

## Adapted material

`authorization.md` and `data-isolation.md` adapt text from Cloudflare's MIT-licensed
[`security-audit-skill`](https://github.com/cloudflare/security-audit-skill/tree/c1c8a8c1471069fb0e188eeaff69b8e8db6564a8)
at commit `c1c8a8c1471069fb0e188eeaff69b8e8db6564a8`. The owner approved the download on
8 November 2026. Both files were rewritten for this product; they are not upstream-conformant and
do not reproduce the upstream workflow.

| Bundled file        | Adapted from                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `authorization.md`  | `WEB-PROTOCOL-AND-AUTH.md` (scope note, core discipline, access-path identity and credential binding, universal moves, validation rules); `HUNTING.md` (core hunting method, depth bound, candidate gate); `RECONNAISSANCE.md` (principals, authority, controls, entry surfaces, and selection from observed boundaries)                                                       |
| `data-isolation.md` | `DATA-ISOLATION-AND-LIFECYCLE.md` (core discipline, tenant and object isolation, derived-data disclosure, export/backup/restore and migration, deletion/revocation/lifecycle, universal moves, validation rules); `HUNTING.md` (core hunting method, depth bound, candidate gate); `RECONNAISSANCE.md` (entry surfaces, copies, sinks, and selection from observed boundaries) |

The following upstream material was deliberately left out.

- From the web/authentication companion: HTTP framing and desynchronization, cache poisoning and
  deception, response-header injection, browser CSRF and cookie-scope detail, JWT/OAuth/OIDC/SAML
  verification, MFA, passkeys, account linking, password recovery, API-key distribution, and mTLS.
  Only the identity and access-path reasoning needed by the Node.js HTTP authorization profile was
  retained.
- From the data-isolation companion: provider-level cloud storage, replica, and backup policy that
  source cannot establish. The bundled text keeps only access-relevant lifecycle reasoning.
- From the hunting and reconnaissance material: parallel agents, scratch and artifact promotion,
  audit output directories, ledgers, validators, report schemas, and upstream status labels. The
  bundled text keeps the actor, resource, violated rule, necessary conditions, strongest control,
  and outcome reasoning, and states that findings are model proposals and that evidence states come
  only from the backend and managed observations.

## License

The adapted material is distributed under the following MIT license, copied verbatim from the
pinned upstream revision.

```text
MIT License

Copyright (c) 2025-2026 Cloudflare, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
