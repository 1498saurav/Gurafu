# Security policy

Gurafu is a browser-local mapping viewer and authoring workspace. It never executes imported SQL. Treat uploaded mappings and generated YAML, JSON and SVG exports as confidential if they contain confidential metadata. Do not use a public deployment for employer data without authorization.

Report vulnerabilities privately via GitHub's Security tab (private vulnerability reporting should be enabled by the maintainer). Do not include secrets, proprietary mappings or exploit payloads in public issues.

Controls: safe YAML core schema, disabled aliases, bounded depth, file size and graph size limits, rejection of prototype-related keys, text-only DOM insertion, production CSP, pinned direct npm versions, lockfile-based CI, scheduled npm advisory audits and Dependabot. GitHub Pages serves public static content; the production CSP is a meta policy, not a full set of security response headers.

Drafts stay in page memory by default. The **Save draft in this browser**
option stores the current graph, original mapping values, workspace annotations,
and layout in local storage for this site. The saved copy may contain the
original YAML's sensitive fields and source SQL. It persists until explicitly
deleted or removed with browser site data. Turning saving off stops updates.
Use **Delete saved draft** to remove the copy. Only opt in on a browser profile
where retaining these mappings is allowed. Each origin holds one recovery copy.

A same-origin Web Worker serializes and reparses generated documents and
validates source edits against the same safe parser and graph limits as
import. Superseded and timed-out jobs are terminated. YAML is rendered as text
and copy or download requires an explicit action.

Before publishing, verify the committed lockfile with `npm ci` and run audits, formatting checks, lint, tests, and the build. Enable private reporting, secret scanning, push protection, and CodeQL in repository settings. Audit findings are not proof of exploitation and passing audits is not a guarantee of security. Workflow tags still need immutable SHA pinning for stronger supply-chain assurance. Review all dependency licenses and attribution, particularly ELK's EPL-2.0 distribution obligations; Gurafu's Apache-2.0 license does not relicense its dependencies.
