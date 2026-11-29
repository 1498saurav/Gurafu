# YAML Builder

Gurafu’s **Design** mode turns an editable graph into YAML mappings. **Explore** and **Design**
share the canvas, current sink, selection, layout and zoom. Switch to **Design** to edit an
imported mapping, or choose **+ Create entity** on an empty canvas to start from scratch.

## Build and map a graph

1. Create an entity from the empty canvas, the canvas context menu or a double-click on the
   background. Select an entity and drag a connection handle to another entity or to empty space.
   You can also click a handle and choose the destination, or use the selection toolbar.
2. Open **Source tables** in the **Inspector**, choose a source document and add a named table.
   Use **Graph sink** in the Inspector to add a named sink. The sink selector switches which graph
   you see and edit. A new workspace defaults to `neptune`.
3. Select each entity or relationship, open **Mapping configuration**, choose its source table,
   enter the ordered ID columns and any properties, then choose **Save mapping**. New graph
   items appear immediately. Until assigned to a source table, their YAML appears under an
   unnamed draft table.
4. Open **Validation** to review issues across all sinks. Selecting an issue switches to that
   sink when needed and opens the corresponding mapping in the Inspector.

| Where                 | Mapping fields                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| Source document       | `target_schema` and other top-level metadata are retained and can be edited in YAML source.                |
| Source table          | `name`, ordered `primary_keys`, multiline `sql` and `refresh_source` (omitted, `true` or `false`).         |
| Graph sink            | `tables[].sinks.<sink>` with `vertex` and `edges` entries.                                                 |
| Vertex                | `label`, ordered `id_column` and optional `properties`.                                                    |
| Directed relationship | `label`, `from.label`, `to.label`, ordered `from.id_column` and `to.id_column`, and optional `properties`. |

The Inspector accepts one column or property string per line. The order of composite IDs and
primary keys is preserved. Each vertex and each relationship endpoint needs at least one ID
column. SQL stays in the browser as text. Entity descriptions and property data types are
workspace annotations and are excluded from mapping YAML.

Entity identity is case-sensitive within a sink after trimming outer whitespace. Renaming an
entity updates its vertex definitions and relationship endpoints in that sink. Select a
relationship to rename it, reverse its direction or reconnect either end. Self-relationships and
parallel relationships with distinct names can be created. Imported repeated definitions and
parallel relationships are retained. When deleting an entity, the confirmation lists the
relationships that will also be removed. Removing a single vertex mapping keeps its relationships.
Move or remove a source table’s graph mappings before deleting the table.

## Preview, edit and export YAML

- Open **YAML** and select an individual source document or **Super YAML (visualization bundle)**.
  **Compare original** shows the imported document’s values alongside the generated YAML when an
  import baseline exists. Generated YAML drops comments and may change indentation and quoting.
- In **Design**, choose **Edit source** and then **Validate and apply**. A source edit is checked
  with the other source documents. A Super YAML edit must keep the bundle format. An importable
  edit is applied as one undoable change. If parsing fails, the current graph stays in place.
  An importable edit can still surface mapping issues in **Validation**.
- **Copy YAML** and **Export YAML** are enabled after mapping issues are resolved across all
  sinks and the selected document passes the import checks. Referenced-only entities remain
  visible. Add a vertex definition for them to complete the mapping. Reimport companion files
  together when relationships depend on definitions in other sources.
- Use **Export Super YAML** to exchange the full visualization bundle, including source metadata
  and provenance. In **Explore**, an unchanged import can also be exported as a bundle with
  legacy mapping warnings. Use individual source exports for the standard mapping format.

## Undo and draft recovery

**Undo** and **Redo** in Design cover up to 40 graph and mapping changes, including **Reset
graph**. Use Ctrl/⌘+Z and Ctrl/⌘+Shift+Z. Switching between Explore and Design keeps the current
workspace. **Import YAMLs** replaces the workspace and asks for confirmation when there are
unsaved changes. **Add YAMLs** appends source documents to the current workspace.

Drafts stay in page memory by default. In **Draft**, opt into **Save draft in this browser** to
save one recovery copy for this site. The copy can include source SQL, imported metadata,
workspace annotations and layout. After a reload, use **Restore saved draft** to open it. Turning
off saving stops updates. Use **Delete saved draft** or clear browser site data to remove the
copy. Undo history is session-only.

See [Architecture](../ARCHITECTURE.md) for the model and validation flow and
[Contributing](../../CONTRIBUTING.md) for the production browser check.
