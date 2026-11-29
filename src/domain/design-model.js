import { buildGraph, mappingNameError, sinksOf } from './graph-model.js';
import { BUNDLE_FORMAT, mergeMappings } from './mapping-bundle.js';
import { isUnsafeMappingKey, LIMITS } from './import-limits.js';

export const DEFAULT_SINK = 'neptune';
const UNMAPPED = 'unmapped';
const labelOf = (value) => value.trim();
const rowIds = (table, sink) => (Object.hasOwn(table.edgeIds, sink) ? table.edgeIds[sink] : []);

function requiredName(value) {
    const error = mappingNameError(value);
    if (error) throw new Error(error);
    return labelOf(value);
}

function indexRows(rows, keyOf) {
    const index = new Map();
    for (const row of rows) {
        const key = keyOf(row);
        if (!index.has(key)) index.set(key, []);
        index.get(key).push(row);
    }
    return index;
}

const tableKey = (source, name) => JSON.stringify([source, name]);
const edgeKey = (edge) => JSON.stringify([edge.label, edge.from.label, edge.to.label].map(labelOf));

export function createDesignModel(config, newId, previous, append = false) {
    config ??= mergeMappings([{ filename: 'mapping.yaml', config: { tables: [] } }]);
    const prior = indexRows(previous?.tables ?? [], (table) =>
        tableKey(table.sourceId, table.value.name),
    );
    const tables = config.tables.map(({ ontology_source_id: sourceId, ...value }) => {
        const original = prior.get(tableKey(sourceId, value.name))?.shift();
        if (append && original) return original;
        const edgeIds = Object.fromEntries(
            Object.entries(value.sinks ?? {})
                .filter(([, mapping]) => Array.isArray(mapping?.edges))
                .map(([sink, mapping]) => {
                    const rows = original?.value.sinks?.[sink]?.edges;
                    const oldEdges = Array.isArray(rows) ? rows : [];
                    const available = indexRows(
                        oldEdges.map((edge, index) => ({
                            edge,
                            id: rowIds(original, sink)[index],
                        })),
                        ({ edge }) => edgeKey(edge),
                    );
                    return [
                        sink,
                        mapping.edges.map(
                            (edge) => available.get(edgeKey(edge))?.shift()?.id ?? newId(),
                        ),
                    ];
                }),
        );
        return { id: original?.id ?? newId(), sourceId, value, edgeIds };
    });
    return {
        sources: config.ontology_sources,
        tables,
        scratch: (append && previous?.scratch) || {
            id: UNMAPPED,
            sourceId: null,
            value: { name: 'Unmapped', sinks: {} },
            edgeIds: {},
        },
        identities: previous?.identities ?? [],
        annotations: previous?.annotations ?? {},
    };
}

export function designSinks(model) {
    const sinks = sinksOf({ tables: [...model.tables, model.scratch].map((table) => table.value) });
    return sinks.length ? sinks : [DEFAULT_SINK];
}

function registeredTables(model, sink) {
    return [...model.tables, model.scratch].filter((table) => {
        const mapping = table.value.sinks?.[sink];
        return Array.isArray(mapping?.vertex) || Array.isArray(mapping?.edges);
    });
}

function tablesForGraph(model) {
    const scratch = model.scratch;
    return Object.keys(scratch.value.sinks).length ? [...model.tables, scratch] : model.tables;
}

function sourceSchema(sources) {
    const schemas = new Set(sources.map((source) => source.metadata.target_schema ?? null));
    if (schemas.size === 1) return [...schemas][0];
}

function bundle(sources, tables) {
    const schema = sourceSchema(sources);
    return {
        ontology_bundle: BUNDLE_FORMAT,
        ...(schema != null && {
            target_schema: typeof schema === 'object' ? structuredClone(schema) : schema,
        }),
        ontology_sources: sources,
        tables: tables.map(({ sourceId, value }) => ({ ...value, ontology_source_id: sourceId })),
    };
}

export function designDocument(model, sourceId = '', includeUnmapped = true) {
    const firstSource = model.sources[0].id;
    const tables = model.tables.slice();
    const scratchSinks = Object.fromEntries(
        Object.entries(model.scratch.value.sinks).filter(
            ([, mapping]) => mapping.vertex?.length || mapping.edges?.length,
        ),
    );
    if (includeUnmapped && Object.keys(scratchSinks).length) {
        tables.push({
            sourceId: firstSource,
            value: { name: '', sinks: scratchSinks },
        });
    }
    if (!sourceId) return bundle(model.sources, tables);
    const source = model.sources.find((item) => item.id === sourceId);
    return {
        ...source.metadata,
        tables: tables.filter((table) => table.sourceId === sourceId).map((table) => table.value),
    };
}

export function reconcileIdentities(model, newId) {
    const existing = new Map(
        model.identities.map(({ sink, label, id }) => [JSON.stringify([sink, label]), id]),
    );
    const identities = [];
    for (const sink of designSinks(model)) {
        const labels = new Set();
        for (const table of registeredTables(model, sink)) {
            const mapping = table.value.sinks[sink];
            for (const vertex of mapping.vertex ?? []) labels.add(labelOf(vertex.label));
            for (const edge of mapping.edges ?? []) {
                labels.add(labelOf(edge.from.label));
                labels.add(labelOf(edge.to.label));
            }
        }
        for (const label of labels) {
            identities.push({
                sink,
                label,
                id: existing.get(JSON.stringify([sink, label])) ?? newId(),
            });
        }
    }
    const ids = new Set(identities.map(({ id }) => id));
    const annotations = Object.fromEntries(
        Object.entries(model.annotations).filter(([id]) => ids.has(id)),
    );
    return { ...model, identities, annotations };
}

function inspectMapping(model, sink, graph, edgeIds, refs) {
    const issues = [];
    function issue(kind, id, message) {
        issues.push({ kind, id, sink, message });
    }
    function isColumnList(value, required = false) {
        return (
            (!required && value == null) ||
            (Array.isArray(value) &&
                (!required || value.length > 0) &&
                value.every((item) => typeof item === 'string' && item.trim()))
        );
    }
    for (const node of graph.nodes) {
        if (!node.definitions.length)
            issue('node', node.id, `${node.label} needs a vertex definition.`);
    }
    for (const table of registeredTables(model, sink)) {
        const mapping = table.value.sinks[sink];
        const t = table.value;
        function check(kind, id, context, config) {
            if (table.id === UNMAPPED) issue(kind, id, `${context} needs a source table.`);
            if (!isColumnList(t.primary_keys))
                issue(kind, id, `${t.name} has invalid primary keys.`);
            if (t.sql != null && typeof t.sql !== 'string')
                issue(kind, id, `${t.name} needs text for source SQL.`);
            if (t.refresh_source != null && typeof t.refresh_source !== 'boolean')
                issue(kind, id, `${t.name} has an unsupported refresh flag.`);
            if (!isColumnList(config.properties))
                issue(
                    kind,
                    id,
                    `${context} has unsupported properties. Use nonempty strings in the mapping.`,
                );
        }
        for (const vertex of mapping.vertex ?? []) {
            const id = refs.get(labelOf(vertex.label));
            check('node', id, vertex.label, vertex);
            if (!isColumnList(vertex.id_column, true))
                issue('node', id, `${vertex.label} needs vertex ID columns.`);
        }
        (mapping.edges ?? []).forEach((edge, index) => {
            const id = edgeIds.get(table.id)[index];
            check('edge', id, edge.label, edge);
            if (!isColumnList(edge.from.id_column, true))
                issue('edge', id, `${edge.label} needs source ID columns.`);
            if (!isColumnList(edge.to.id_column, true))
                issue('edge', id, `${edge.label} needs target ID columns.`);
        });
    }
    return issues;
}

export function projectDesign(model, sink) {
    const tables = tablesForGraph(model);
    const original = buildGraph(bundle(model.sources, tables), sink);
    const refs = new Map(
        model.identities.filter((item) => item.sink === sink).map(({ label, id }) => [label, id]),
    );
    const edgeIds = new Map(tables.map((table) => [table.id, rowIds(table, sink)]));
    const edgeRefs = new Map(
        original.edges.map((edge) => {
            const index = Number(edge.id.split(':').at(-1));
            return [edge.id, edgeIds.get(tables[edge.tableIndex].id)[index]];
        }),
    );
    const graph = {
        ...original,
        tableCount: model.tables.length,
        nodes: original.nodes.map((node) => ({
            ...node,
            label: node.id,
            id: refs.get(node.id),
            references: node.references.map((id) => edgeRefs.get(id)),
            definitions: node.definitions.map((def) => ({
                ...def,
                tableId: tables[def.tableIndex].id,
                unmapped: tables[def.tableIndex].id === UNMAPPED,
            })),
        })),
        edges: original.edges.map((edge) => ({
            ...edge,
            id: edgeRefs.get(edge.id),
            source: refs.get(edge.source),
            target: refs.get(edge.target),
            sourceLabel: edge.source,
            targetLabel: edge.target,
            tableId: tables[edge.tableIndex].id,
            unmapped: tables[edge.tableIndex].id === UNMAPPED,
        })),
    };
    const issues = inspectMapping(model, sink, graph, edgeIds, refs);
    const incomplete = new Set(issues.map(({ id }) => id));
    for (const item of [...graph.nodes, ...graph.edges]) item.incomplete = incomplete.has(item.id);
    return { graph, issues };
}

export function designMappings(model, sink, selection) {
    const identity = model.identities.find(
        (item) => item.sink === sink && item.id === selection.id,
    );
    return registeredTables(model, sink).flatMap((table) => {
        const mapping = table.value.sinks[sink];
        const kind = selection.kind === 'node' ? 'vertex' : 'edges';
        return (mapping[kind] ?? []).flatMap((value, index) =>
            (
                identity
                    ? identity.label === labelOf(value.label)
                    : rowIds(table, sink)[index] === selection.id
            )
                ? [{ table, kind, value, index }]
                : [],
        );
    });
}

function changeTable(model, id, change) {
    if (id === UNMAPPED) return { ...model, scratch: change(model.scratch) };
    if (!model.tables.some((table) => table.id === id))
        throw new Error('Choose an existing source table.');
    return {
        ...model,
        tables: model.tables.map((table) => (table.id === id ? change(table) : table)),
    };
}

function changeSink(table, sink, change) {
    const sinks = table.value.sinks ?? {};
    if (typeof sinks !== 'object' || Array.isArray(sinks)) {
        throw new Error('This table has an unsupported sink configuration. Choose another table.');
    }
    const mapping = Object.hasOwn(sinks, sink) ? sinks[sink] : undefined;
    if (mapping != null && (typeof mapping !== 'object' || Array.isArray(mapping))) {
        throw new Error(
            'This table has an incompatible configuration for the selected sink. Choose another table.',
        );
    }
    const next = change(mapping ?? {}, rowIds(table, sink));
    return {
        ...table,
        value: { ...table.value, sinks: { ...sinks, [sink]: next.mapping } },
        edgeIds: { ...table.edgeIds, [sink]: next.edgeIds },
    };
}

function changeRows(model, tableId, sink, kind, change) {
    return changeTable(model, tableId, (table) =>
        changeSink(table, sink, (mapping, ids) => {
            const [rows, edgeIds = ids] = change(mapping[kind] ?? [], ids);
            return { mapping: { ...mapping, [kind]: rows }, edgeIds };
        }),
    );
}

export function addTable(model, sourceId, value, newId) {
    if (!model.sources.some((source) => source.id === sourceId))
        throw new Error('Choose a source file.');
    if (model.tables.length >= LIMITS.tables) throw new Error('Workspace table limit reached.');
    const table = {
        id: newId(),
        sourceId,
        value: { ...value, name: requiredName(value.name) },
        edgeIds: {},
    };
    const following = new Set(
        model.sources
            .slice(model.sources.findIndex((source) => source.id === sourceId) + 1)
            .map(({ id }) => id),
    );
    const before = model.tables.findIndex((item) => following.has(item.sourceId));
    const tables = model.tables.slice();
    tables.splice(before === -1 ? tables.length : before, 0, table);
    return { ...model, tables };
}

export function updateTable(model, tableId, update) {
    return changeTable(model, tableId, (table) => {
        const value = update(table.value);
        requiredName(value.name);
        return { ...table, value };
    });
}

function lookup(model, sink, id) {
    const item = model.identities.find((entry) => entry.sink === sink && entry.id === id);
    if (!item) throw new Error('Choose an existing entity.');
    return item;
}

function uniqueLabel(model, sink, label, except) {
    if (
        model.identities.some(
            (item) => item.sink === sink && item.label === label && item.id !== except,
        )
    ) {
        throw new Error(`An entity named “${label}” already exists in this sink.`);
    }
}

export function addNode(model, sink, name, newId) {
    if (isUnsafeMappingKey(sink) || mappingNameError(sink))
        throw new Error('Enter a supported sink name.');
    const label = requiredName(name);
    uniqueLabel(model, sink, label);
    const id = newId();
    const next = changeRows(model, UNMAPPED, sink, 'vertex', (rows) => [
        [...rows, { label, id_column: [], properties: [] }],
    ]);
    return { model: { ...next, identities: [...next.identities, { sink, label, id }] }, id };
}

function eachMapping(model, sink, change) {
    const registered = new Set(registeredTables(model, sink).map((table) => table.id));
    const apply = (table) => (registered.has(table.id) ? changeSink(table, sink, change) : table);
    return { ...model, tables: model.tables.map(apply), scratch: apply(model.scratch) };
}

export function updateNode(model, sink, id, { name, description, propertyTypes }) {
    const old = lookup(model, sink, id);
    const label = requiredName(name ?? old.label);
    uniqueLabel(model, sink, label, id);
    function rename(value) {
        return labelOf(value.label) === old.label ? { ...value, label } : value;
    }
    const next =
        label === old.label
            ? model
            : eachMapping(model, sink, (mapping, edgeIds) => ({
                  mapping: {
                      ...mapping,
                      ...(mapping.vertex && { vertex: mapping.vertex.map(rename) }),
                      ...(mapping.edges && {
                          edges: mapping.edges.map((edge) => {
                              const from = rename(edge.from);
                              const to = rename(edge.to);
                              return from === edge.from && to === edge.to
                                  ? edge
                                  : { ...edge, from, to };
                          }),
                      }),
                  },
                  edgeIds,
              }));
    return {
        ...next,
        identities: next.identities.map((item) => (item.id === id ? { ...item, label } : item)),
        annotations:
            description === undefined && propertyTypes === undefined
                ? next.annotations
                : {
                      ...next.annotations,
                      [id]: {
                          ...next.annotations[id],
                          ...(description !== undefined && { description }),
                          ...(propertyTypes !== undefined && { propertyTypes }),
                      },
                  },
    };
}

export function deleteNode(model, sink, id) {
    const { label } = lookup(model, sink, id);
    return eachMapping(model, sink, (mapping, edgeIds) => {
        const retained = (mapping.edges ?? []).flatMap((edge, index) =>
            [edge.from, edge.to].some((endpoint) => labelOf(endpoint.label) === label)
                ? []
                : [index],
        );
        return {
            mapping: {
                ...mapping,
                ...(mapping.vertex && {
                    vertex: mapping.vertex.filter((vertex) => labelOf(vertex.label) !== label),
                }),
                ...(mapping.edges && { edges: retained.map((index) => mapping.edges[index]) }),
            },
            edgeIds: retained.map((index) => edgeIds[index]),
        };
    });
}

export function duplicateNode(model, sink, id, newId) {
    const { label } = lookup(model, sink, id);
    let suffix = 1;
    const used = new Set(
        model.identities.filter((item) => item.sink === sink).map((item) => item.label),
    );
    let name;
    do {
        const ending = suffix === 1 ? ' copy' : ` copy ${suffix}`;
        name = label.slice(0, LIMITS.labelLength - ending.length) + ending;
        suffix++;
    } while (used.has(name));
    const added = addNode(model, sink, name, newId);
    const definitions = designMappings(model, sink, { kind: 'node', id });
    const next = definitions.length
        ? changeRows(added.model, UNMAPPED, sink, 'vertex', (rows) => [
              [
                  ...rows.slice(0, -1),
                  ...definitions.map(({ value }) => ({ ...structuredClone(value), label: name })),
              ],
          ])
        : added.model;
    return {
        ...added,
        model: {
            ...next,
            annotations: { ...next.annotations, [added.id]: { ...model.annotations[id] } },
        },
    };
}

function assertDistinctEdge(model, sink, edge, except) {
    const signature = edgeKey(edge);
    const count = registeredTables(model, sink).some((table) =>
        table.value.sinks[sink].edges?.some(
            (item, index) => rowIds(table, sink)[index] !== except && edgeKey(item) === signature,
        ),
    );
    if (count)
        throw new Error(
            'This directed relationship already exists. Use a different relationship name.',
        );
}

export function addEdge(model, sink, { name, source, target }, newId) {
    const edge = {
        label: requiredName(name),
        from: { label: lookup(model, sink, source).label, id_column: [] },
        to: { label: lookup(model, sink, target).label, id_column: [] },
    };
    assertDistinctEdge(model, sink, edge);
    const id = newId();
    return {
        model: changeRows(model, UNMAPPED, sink, 'edges', (rows, ids) => [
            [...rows, edge],
            [...ids, id],
        ]),
        id,
    };
}

function edgeMapping(model, sink, id) {
    const mapping = designMappings(model, sink, { kind: 'edge', id })[0];
    if (!mapping) throw new Error('Choose an existing relationship.');
    return mapping;
}

function rewriteEdge(model, sink, id, rewrite) {
    const { table, index, value } = edgeMapping(model, sink, id);
    const updated = rewrite(value);
    if (
        updated.label !== value.label ||
        updated.from.label !== value.from.label ||
        updated.to.label !== value.to.label
    ) {
        assertDistinctEdge(model, sink, updated, id);
    }
    return changeRows(model, table.id, sink, 'edges', (rows) => [
        rows.map((row, at) => (at === index ? updated : row)),
    ]);
}

export function updateEdge(model, sink, id, { name, source, target }) {
    return rewriteEdge(model, sink, id, (edge) => ({
        ...edge,
        ...(name !== undefined &&
            requiredName(name) !== labelOf(edge.label) && { label: requiredName(name) }),
        ...(source !== undefined &&
            lookup(model, sink, source).label !== labelOf(edge.from.label) && {
                from: { ...edge.from, label: lookup(model, sink, source).label },
            }),
        ...(target !== undefined &&
            lookup(model, sink, target).label !== labelOf(edge.to.label) && {
                to: { ...edge.to, label: lookup(model, sink, target).label },
            }),
    }));
}

export const reconnectEdge = (model, sink, id, endpoint, entity) =>
    updateEdge(model, sink, id, { [endpoint]: entity });

export const reverseEdge = (model, sink, id) =>
    rewriteEdge(model, sink, id, (edge) => ({ ...edge, from: edge.to, to: edge.from }));

export function deleteEdge(model, sink, id) {
    const { table, index } = edgeMapping(model, sink, id);
    return changeRows(model, table.id, sink, 'edges', (rows, ids) => [
        rows.filter((_, at) => at !== index),
        ids.filter((_, at) => at !== index),
    ]);
}

export function updateDesignMapping(model, sink, { table, kind, index }, destination, update) {
    const value = table.value.sinks[sink][kind][index];
    const id = kind === 'edges' ? rowIds(table, sink)[index] : undefined;
    if (destination === table.id) {
        return changeRows(model, table.id, sink, kind, (rows) => [
            rows.map((row, at) => (at === index ? update(row) : row)),
        ]);
    }
    const removed = changeRows(model, table.id, sink, kind, (rows, ids) => [
        rows.filter((_, at) => at !== index),
        id ? ids.filter((_, at) => at !== index) : ids,
    ]);
    return changeRows(removed, destination, sink, kind, (rows, ids) => [
        [...rows, update(value)],
        id ? [...ids, id] : ids,
    ]);
}

export function addVertexMapping(model, sink, id) {
    const { label } = lookup(model, sink, id);
    return changeRows(model, UNMAPPED, sink, 'vertex', (rows) => [
        [...rows, { label, id_column: [], properties: [] }],
    ]);
}

export function deleteVertexMapping(model, sink, { table, index }) {
    return changeRows(model, table.id, sink, 'vertex', (rows) => [
        rows.filter((_, at) => at !== index),
    ]);
}

export function addDesignSink(model, name) {
    const sink = requiredName(name);
    if (isUnsafeMappingKey(sink)) throw new Error('Choose a different sink name.');
    if (registeredTables(model, sink).length) throw new Error('This sink already exists.');
    return changeRows(model, UNMAPPED, sink, 'vertex', (rows) => [rows]);
}

export function deleteTable(model, tableId) {
    const table = model.tables.find((item) => item.id === tableId);
    if (!table) throw new Error('Choose an existing source table.');
    if (
        Object.values(table.value.sinks ?? {}).some(
            (mapping) => mapping?.vertex?.length || mapping?.edges?.length,
        )
    ) {
        throw new Error('Move or remove the graph mappings before deleting this source table.');
    }
    return { ...model, tables: model.tables.filter((item) => item.id !== tableId) };
}

export function designBundleForAppend(model) {
    return bundle(model.sources, model.tables);
}

export function exportDesignGraph(model, sink) {
    return buildGraph(bundle(model.sources, tablesForGraph(model)), sink);
}
