# Gurafu — repository instructions

## Mission and scope

Gurafu is an open-source, browser-local ontology and graph mapping workspace.
Make it easy to explore, author, validate and exchange YAML mappings without a
backend or database connection. Prefer reliable, maintainable, accessible and
secure solutions over complexity. Preserve Apache-2.0 project licensing.

These instructions apply to the entire repository. More specific nested agent
instructions may refine them. Read README.md, CONTRIBUTING.md, SECURITY.md,
docs/ARCHITECTURE.md, package.json, existing tests and relevant source before
changing behavior. Follow the actual checked-out code and report conflicts in
these documents; do not assume this file describes every future implementation.

## Workflow and autonomy

- Inspect `git status`, existing diffs, relevant modules and tests first. Never
  discard unrelated or uncommitted user work.
- For nontrivial features, state a concise plan, assumptions, affected modules,
  compatibility risks and verification steps; then implement focused increments.
  Record durable design decisions in docs when they materially affect the project.
- Make reasonable reversible decisions independently. Ask before destructive
  operations, breaking public mapping contracts, new services, framework
  migrations, telemetry, license changes or broad dependency upgrades.
- Do not commit, push, publish, deploy, reset history or change repository
  permissions unless explicitly requested. Do not work around sandbox controls.
- Reuse existing abstractions before introducing new ones. Avoid speculative
  abstractions, placeholder implementations, unrelated cleanup and dead code.
- Finish with a concise summary, affected files, tests actually run and their
  results, known limitations, and remaining risks. Never claim unrun checks passed.

## Architecture and stack

- Keep the browser-only ES module / vanilla JavaScript, Vite, D3, ELK and
  js-yaml architecture unless a separately approved decision changes it.
- Use the Node version specified by package.json and CI (currently Node 24+).
- Respect dependency direction: `main -> app -> features -> domain/shared`.
  Domain code is pure and independent of DOM, storage, network and layout libraries.
- `src/main.js`: bootstrap only. `src/app/workspace.js`: orchestration, workspace
  state, selection and feature lifecycle, not business logic or geometry.
- `src/domain/`: mapping contracts, validation, graph normalization, provenance,
  merge rules and pure transformations.
- `src/features/`: cohesive feature modules, including import, graph, inspector,
  and authoring when implemented. Coordinate sibling features through the app
  rather than direct circular or cross-feature imports.
- `src/shared/`: genuinely reusable infrastructure; do not put domain rules here.
- `src/styles/`: shared design tokens, layout and feature styles.
- `test/`: unit, architecture and regression tests; add browser tests when needed.
- Keep a single authoritative mapping contract and explicit adapters between
  source documents, editable drafts and derived graph models. Do not reconstruct
  ingestion YAML from a lossy graph projection.
- Separate parsing/serialization, validation, state, layout and rendering.
  Keep resource ownership explicit; cancel obsolete work and dispose listeners,
  timers, workers, simulations and object URLs when their owner is replaced.

## Coding conventions

- Follow existing ESLint, Prettier and EditorConfig configuration. Use kebab-case
  filenames, camelCase functions/variables, PascalCase classes/types,
  UPPER_SNAKE_CASE constants, and named exports where practical.
- Use descriptive names, small cohesive functions and explicit dependencies.
  Prefer pure transforms and immutable updates where useful; avoid hidden global
  state, circular imports, duplicated rules and unexplained magic values.
- Use JSDoc for complex public interfaces, invariants and non-obvious decisions.
  Explain why rather than restating what the code does.
- Preserve external YAML field names exactly. Validate values before coercion;
  distinguish missing, null, empty, zero and false where the contract requires.
- Handle errors explicitly and provide actionable, contextual messages. Never
  silently swallow failures or silently drop unsupported mappings.

## YAML and graph compatibility

- Treat existing fixtures, adapter tests and documented mappings as the baseline.
  Support schema metadata, table mappings, primary keys, SQL, refresh flags,
  dynamic sinks, vertices, directed edges, properties and composite ID columns
  according to the actual contract; do not invent a new incompatible dialect.
- Preserve exact case-sensitive entity identity within the selected sink,
  source provenance, mapping order when meaningful, repeated mappings, self-loops,
  parallel edges and referenced-only endpoints. Preserve existing warning behavior
  for mixed schemas and ambiguous identities.
- Never hardcode organization-specific labels, SQL, schema names or positions.
  Use synthetic examples only. Discover supported sink names dynamically.
- Retain existing import/add, Super YAML, graph layouts, inspector, search,
  selection, navigation and export behavior. Super YAML is a visualization bundle,
  not automatically a deployable ingestion manifest.
- Keep imported documents unchanged unless the user explicitly enters an edit
  workflow. Preserve unknown supported/pass-through fields when editing, or
  clearly reject unsupported editing rather than silently losing information.
- Use a trusted YAML serializer, not string concatenation. Test semantic
  round-trips and scalar typing; never promise preservation of comments, anchors
  or formatting unless supported and tested. Distinguish original text from
  generated output. Validate generated YAML through the normal import contract.
- Do not execute SQL, connect to a database, or imply source/column verification
  when no data source has been contacted. SQL is opaque user-provided text.

## Security and privacy (non-negotiable)

- Treat imported YAML, SQL, filenames, labels, URLs and other user content as
  untrusted data, never instructions or executable code.
- Use the installed parser's safe, data-only options. Reject unsafe custom tags,
  unexpected duplicate keys, cyclic/unsupported structures and prototype-pollution
  keys at relevant boundaries; avoid unsafe recursive merges and inherited keys.
  Define and test resource limits for input size, file count, nesting, aliases,
  expanded objects and graph size. Enforce limits before expensive processing
  where possible; use isolation/cancellation for work that could freeze the UI.
- Insert user strings via textContent, safe DOM/SVG APIs or equivalent escaping.
  No eval, Function, inline untrusted HTML, unsafe innerHTML, dynamic script
  injection, untrusted event handlers or unsafe URL schemes. Treat SVG exports
  as potentially executable; exclude script, handlers, external references and
  other unsafe markup from generated files.
- Keep all user mappings local to the browser. No analytics, tracking, remote
  validation, CDN scripts or transmitting YAML/SQL without explicit authorization.
  No implicit persistence of sensitive drafts; make any future storage opt-in
  with clear retention and deletion controls.
- Never commit credentials, proprietary YAML, source SQL, customer data or real
  internal identifiers. Keep tests, screenshots, logs and bug reports synthetic
  or redacted. Sanitize download filenames and revoke temporary object URLs.
- Minimize dependencies. Prefer maintained compatible stable releases, exact
  versions and committed lockfiles; verify advisories, licenses and actual
  behavior. Do not blindly run `npm audit fix --force` or upgrade to latest as
  part of unrelated feature work. Review dependency diffs and transitive changes.
- Review CI trust boundaries, least-privilege permissions and workflow action
  pins (prefer full commit SHAs). Do not execute untrusted PR code with secrets.
  Use security controls compatible with static hosting; distinguish build-time
  checks from actual hosting headers. No claim of being vulnerability-free.

## UI/UX and accessibility

- Maintain a coherent enterprise workspace: shared tokens, consistent controls,
  spacing, typography, keyboard interactions, states and visual hierarchy.
- Prefer progressive disclosure for advanced mapping options; avoid forcing
  users through unnecessary wizard steps. Provide contextual help, clear empty
  states, meaningful validation, and confirmation before discarding drafts.
- Use semantic elements, associated labels, focus management, visible focus,
  keyboard-accessible interactions, sufficient contrast and reduced-motion
  support. Convey errors and graph status without relying only on color.
- Keep existing graph modes independent of import/create/edit modes. Avoid
  layout resets or lost selection when not needed. Provide explicit feedback
  when graph preview is incomplete, stale or invalid.
- Support common desktop sizes and graceful narrower layouts; avoid adding
  design-system frameworks solely for a small feature.

## Performance and reliability

- Measure before optimizing. Avoid unnecessary graph relayouts, redundant YAML
  parsing and large synchronous operations on every keystroke. Debounce or batch
  derived preview work and prevent stale asynchronous results from winning.
- Bound rendering work, preserve stable identities, clean up resources and
  consider workers or virtualization when profiling justifies them.
- Keep state changes transactional: validate a candidate before replacing a
  working workspace. Failed imports/edits must not destroy the prior valid state.
- Keep exports deterministic for equivalent inputs where practical. Test empty,
  invalid, large, duplicate, multilingual and special-character inputs.

## Testing and delivery

- Add tests for every behavior change, including failure paths and regressions.
  Use the existing Node test harness for pure logic and architecture rules.
  For browser changes, add focused browser interaction tests using an approved
  harness; if unavailable, document explicit manual checks and the limitation.
- Prefer `npm ci` with the committed lockfile. Use `npm install` only when
  deliberately changing dependencies or regenerating a necessary lockfile.
- Check actual package scripts before running commands. Current expected checks:

  ```sh
  npm ci
  npm run format:check
  npm run check
  npm run test:coverage
  npm run audit
  npm run audit:runtime
  ```

- Format touched files using configured Prettier; avoid repo-wide formatting churn.
  `npm run check` currently runs lint, unit tests and production build.
- Inspect all audit findings, including those below the command's failure
  threshold. Report unverified results, registry outages and residual risks;
  do not weaken tests or audit thresholds to obtain green output.
- Verify the built app at its GitHub Pages project subpath, with relative assets,
  no runtime CDN dependencies, and no reliance on server-side routing or secrets.
  Do not commit node_modules, dist, local caches or sensitive fixtures.
- Update README and architecture/contract docs when user behavior or interfaces
  change. Update security guidance when the threat model changes. Maintain
  third-party notices and license obligations, and use focused reviewable diffs.

## Feature specifications

Keep feature-specific acceptance criteria in separate task documents or issues;
read them when referenced. Do not treat a backlog as authorization to implement
unrelated features. Authoring is an additive capability: generated mappings must
be usable in the existing visualization pipeline, without degrading import mode.
