# Gurafu

A browser-local workspace for exploring and authoring YAML ontology mappings. The application opens empty. No company configuration, labels, SQL, coordinates, or icon mapping is embedded. `example.yaml` is optional synthetic data.

## Run

Requires Node.js 24 LTS and npm. From this directory:

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. Select **Import YAML** and choose your mapping file. For a static production deployment:

```sh
npm run build
npm run preview
```

Host the generated `dist/` directory on an approved static web server. All YAML parsing and graph layout run locally in the browser; SQL is displayed, never executed. Dependencies are installed at build time, not loaded from public CDNs at runtime.

## Supported mapping contract

The adapter reads `target_schema`, `tables[]`, and `tables[].sinks.<sink>.vertex[]` / `edges[]`. It discovers graph-capable sink names dynamically (preferring `neptune` if present). A vertex has `label`, `id_column`, `properties`; an edge has `label`, `from.label`, `to.label`, endpoint ID columns, and optional properties. Table name, primary keys, SQL and refresh_source are retained as metadata. Labels define entity identity across mappings; multiple mappings, parallel directed relationships, self-loops and composite IDs are retained. Referenced-only endpoints are displayed with a dashed border and reported as warnings, not silently discarded. No source SQL parsing or data execution is performed. The legacy indentation fallback is reported when applied. See `example.yaml` for the shape.

## Design a graph

1. Click **+ Create entity** on the empty canvas, double-click the background, or open its context menu. Give the entity a name. Use **Design** to edit any graph you have imported.
2. Select a card to see four connection handles. Drag a handle to an entity or to open space, then name the relationship and any new entity. You can also click a handle and choose its destination, or use the selection toolbar. Select a relationship to rename it, reverse its direction, reconnect either end, or delete it. Parallel relationships with distinct names and self-relationships are supported.
3. Open **Source tables** in the Inspector to add a named table. In each entity or relationship's **Mapping configuration**, choose the table and supply its ordered ID columns and properties. Use **Validation** to find incomplete mappings. Entity deletion lists associated relationships before confirmation. Source tables are managed separately.
4. Open **YAML** to see the current document, switch between source files and Super YAML, compare with the imported configuration, or validate and apply source edits. Copy and standard YAML exports become available when the workspace passes mapping validation and the selected document passes the normal import checks. When a source depends on definitions in companion files, import those files together to recover the complete graph.
5. Use **Undo** and **Redo** for graph and mapping changes. The shortcuts are Ctrl/⌘+Z and Ctrl/⌘+Shift+Z. **Explore** and **Design** share the current graph, selection, layout, and zoom. Use **Draft** to opt into saving a recovery copy in this browser, restore a copy after reload, delete it, or reset the current graph. Reset is undoable.

Descriptions and property data types are workspace annotations. The ingestion
format specifies property strings and has no documented authoring fields for
those annotations. The generated documents preserve existing source metadata,
including fields the Inspector does not expose. YAML source editing, export,
and comparison work with the document's values and structure. Comments and
formatting are normalized. SQL stays local as opaque text.

## Source structure

- `src/main.js`: entry point.
- `src/app/workspace.js`: application state, layout orchestration and event wiring.
- `src/domain/`: visual graph operations, mapping validation, graph normalization, limits, and Super YAML merge rules.
- `src/features/import/`: YAML parsing and batch validation.
- `src/features/authoring/`: YAML preview, serialization, and opt-in browser recovery.
- `src/features/graph/`: canvas editing, layout, rendering, edge routing, label placement and export.
- `src/features/inspector/`: explorer and inspector UI.
- `src/shared/`: DOM and download utilities.
- `src/styles/`: design styling.
- `test/`: unit and architecture tests.

See [architecture](docs/ARCHITECTURE.md) and [coding standards](CONTRIBUTING.md). Run `npm ci` and `npm run check` for linting, unit tests, and a production build.

## Working with the graph

Enterprise Network is the default: rounded rectangular cards and directed edges. Classic Live Force provides reactive node movement. Switch to left-to-right or top-to-bottom to use the original flowchart layouts. Adjust the spacing slider (40–220); releasing it recalculates layout. Smart labels try several positions along a network edge and suppress labels that would collide; selecting an entity or relationship prioritizes connected labels. All, On selection and Hidden label modes are also available. Click Auto layout to reset manual positions. Use **Move nodes** (V) to drag individual entities, or drag empty canvas space to pan. Use **Pan canvas** (H) to drag the entire view even when starting on a node or relationship. Hold Space temporarily to pan, then release to resume moving nodes (when not editing or activating a focused control). Scroll to zoom, or use the zoom buttons. Dragging preserves manual positions until a new automatic layout is requested (spacing or layout changes also recalculate positions); Fit view does not change positions. Incident edges reroute as curves while untouched edges retain ELK orthogonal routes. Select a node to highlight its neighborhood and inspect every source mapping. Search by name or edge label. Use label controls to reduce clutter. SVG export captures the current view's diagram geometry; JSON exports the normalized schema, not coordinates. Node positions and zoom are workspace metadata. They can be included in an opt-in browser recovery copy and are excluded from generated YAML.

## Scope and validation

This is a source-code starter, not a deployed production service. It is a schema/mapping explorer, not a database or instance-level graph viewer. Drafts and layout positions stay in page memory by default. Gurafu accepts SQL as text and has no authentication. ELK reduces overlap and crossing; the network layout uses collision forces and best-effort label placement, but arbitrary dense graphs can still have edge crossings. Wider spacing can require zooming in after Fit view.

## Multiple YAML files and Super YAML (v1.3)

- **Import YAMLs** selects one or many files in one operation and replaces the current workspace. **Add YAMLs** appends additional files. Files are parsed independently, then validated as a combined graph; malformed files fail the import instead of silently dropping mappings. The layout is recalculated on import/append.
- Entity identity is the exact vertex/endpoint label (case-sensitive), within the currently selected sink. Matching labels are unified across source files, including across schemas; distinct definitions and relationships remain intact, including repeated table mappings and parallel edges. Mixed schemas and duplicate table names produce warnings. If equal labels represent different concepts, rename them before combining. Different sinks remain separate selectable views.
- The inspector shows each mapping's original filename and target schema. `Export Super YAML` exports a single visualization bundle containing the original table mappings, source IDs, and each original file's top-level metadata. A shared `target_schema` is retained only when all sources agree. Explore can export an unchanged import with legacy mapping warnings as a visualization bundle. Reimport the exported bundle or add more mappings to it. This format is intended for visualization, not direct submission to an ingestion pipeline; comments and formatting are not preserved. Original files are never changed.

### Enterprise view (v1.4)

Use the third control beside Move nodes and Pan canvas to toggle a rounded-card force-directed layout showing each entity and its first mapping table. The Layout selector also includes Enterprise. Press again to restore the previous layout. Interaction modes are independent, so dragging and panning remain available. Switching layouts recalculates node positions; Fit view does not. The view uses the current merged model and the existing spacing and label controls.

## v1.5 — Four card-based layouts

Enterprise Network (default), Classic Live Force, Flowchart Left to Right and Flowchart Top to Bottom. The old circular-node view has been removed. In Classic Live Force, drag a card to pin it while other cards react to springs and collision forces. Use Auto layout to release pins and recompute. The spacing slider works in both network modes. Move nodes and Pan canvas remain independent; the Live force view button toggles the classic mode. All modes use the currently imported mapping(s).

## Publish on GitHub Pages

Create an empty public repository named `gurafu`. Before committing, run `npm ci`, `npm run format:check`, `npm run audit`, and `npm run check`. Keep the lockfile committed for CI. Run `npm run deps:latest` only as a deliberate upgrade, then repeat the checks and review changes. Push the project to `main`. In Settings → Pages, choose **GitHub Actions** as the source. The included Pages workflow publishes only `dist/` after checks succeed. Your site will normally be `https://YOUR_USERNAME.github.io/gurafu/`.

See [Security policy](SECURITY.md). The sample is synthetic. Keep production mapping files out of the repository. Gurafu uses Apache-2.0. Review bundled third-party license notices and provide corresponding upstream ELK source access as required by EPL-2.0. ELK source: https://github.com/kieler/elkjs/tree/0.12.2.
