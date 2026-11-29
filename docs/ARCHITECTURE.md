# Architecture

The application is a browser-local, modular frontend. It deliberately uses the existing vanilla JavaScript, D3, ELK and Vite stack; no backend, React migration or database is required.

## Dependency direction

`main → app → features → domain/shared`. Domain modules do not import UI, browser APIs or layout libraries. `main.js` is the entry point; `app/workspace.js` coordinates state and feature calls. The graph renderer owns SVG state and simulation lifetime, while the workspace owns the editable model, selection, and undo/redo history.

- Domain holds graph operations, mapping validation, graph normalization, source resolution, and provenance as pure functions.
- Import parses and validates complete batches before replacing the workspace. Errors retain filenames.
- Authoring owns YAML preview, validated export, and opt-in browser storage.
- Graph: canvas editing, layout strategy, edge geometry, labels, rendering and SVG export. Live force and stable layouts remain separate options.
- Inspector: explorer and detail rendering. Display imported strings as text, never executable HTML.
- Shared: DOM and file download utilities. Styles use neutral tokens and reusable selectors.

## Unified Explore and Design workspace

The canonical model in `src/domain/design-model.js` retains source metadata and provenance
alongside ordered, editable table and sink mappings. Entity IDs track case-sensitive labels
within each sink after trimming outer whitespace. Graph renames keep the same ID and update
vertex definitions and endpoint references. Relationship IDs follow individual entries through
graph edits, including moves between tables. **Explore** and **Design** share the model,
selection and renderer. The workspace manages geometry, tools and zoom separately.

Pure operations update table and sink records while preserving pass-through fields. New cards
and relationships start in an unmapped collection. The graph projection includes these entries
immediately and the YAML preview places them under an unnamed draft table. The workspace
reuses existing same-sink layout positions during edits where possible. Undo and redo retain
up to 40 graph and mapping revisions using shared references to unchanged records.

## Graph projection and YAML validation

`projectDesign` uses the same graph adapter and sink discovery as import. The workspace
collects diagnostics across all sinks while rendering the selected sink. Diagnostics cover
missing vertex definitions, source tables, ID columns and unsupported mapping values.
Incomplete graph items remain selectable so users can correct their mappings.

`designDocument` projects a source document or Super YAML from the editable model. The YAML
panel debounces preview jobs and sends them to a same-origin worker. The worker uses `js-yaml`
to serialize the document and checks export candidates through the safe parser and shared
import validation. Superseded jobs and jobs that exceed the worker timeout are terminated.
Standard exports require a validated document and resolved diagnostics across all sinks.
Explore also supports exporting an unchanged import as Super YAML with legacy mapping
warnings.

Raw source edits use the same import validation. The worker checks an edit to one source
together with its companion sources. The workspace applies a successful result as one undoable
revision if the model is still current. The YAML panel compares generated values against a
snapshot of the imported model. Graph editor IDs, annotations and canvas geometry are excluded
from the mapping documents.

## Local draft recovery

An opt-in, size-bounded recovery copy in browser local storage holds the active model, original
comparison baseline, selection, layout settings, coordinates and zoom. Restoration requires an
explicit action. Turning off saving stops updates. The recovery copy remains until deleted or
browser storage is cleared. History is held in memory per session.

See the [YAML Builder guide](features/YAML_BUILDER.md) for the authoring workflow and supported
fields.

## Engineering constraints

Preserve original labels, composite keys, source metadata and parallel edges. Mixed schemas
produce a warning and matching labels still identify the same entity within a sink. Super YAML
exchanges visualization bundles. Individual source documents use the standard mapping format.
Keep company YAML and credentials out of the repository. The browser treats SQL as text and
never connects to a database.

Future work before production includes broader browser coverage, scale benchmarks, an accessibility audit, and a deployment policy. Add authentication only if required by the hosting environment; this app does not currently implement access control.
