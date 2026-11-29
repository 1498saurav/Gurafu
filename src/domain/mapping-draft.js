import { LIMITS, isUnsafeMappingKey } from './import-limits.js';
import { mappingNameError } from './graph-model.js';

export function createDraft() {
    return { id: 0, kind: 'mapping', target_schema: '', filename: '', children: [] };
}

export function createDraftItem(kind, id) {
    const fields = {
        table: { name: '', primary_keys: [], sql: null, refresh_source: null },
        sink: { name: '' },
        vertex: { label: '', id_column: [], properties: [] },
        edge: {
            label: '',
            from: { label: '', id_column: [] },
            to: { label: '', id_column: [] },
            properties: [],
        },
    };
    return { id, kind, ...fields[kind], children: [] };
}

export function findDraftItem(item, id) {
    if (item.id === id) return item;
    for (const child of item.children) {
        const match = findDraftItem(child, id);
        if (match) return match;
    }
}

export function updateDraftItem(item, id, update) {
    if (item.id === id) return update(item);
    const children = item.children
        .map((child) => updateDraftItem(child, id, update))
        .filter(Boolean);
    return children.length === item.children.length &&
        children.every((child, index) => child === item.children[index])
        ? item
        : { ...item, children };
}

export function duplicateDraftItem(item, nextId) {
    const copy = structuredClone(item);
    function assignIds(node) {
        node.id = nextId();
        node.children.forEach(assignIds);
    }
    assignIds(copy);
    return copy;
}

function* sinkMappings(draft) {
    for (const table of draft.children) {
        for (const sink of table.children) yield { table, sink };
    }
}

export function endpointLabels(draft, sinkName) {
    const labels = new Set();
    for (const { sink } of sinkMappings(draft)) {
        if (sink.name !== sinkName) continue;
        for (const vertex of sink.children) {
            if (vertex.kind === 'vertex' && vertex.label.trim()) labels.add(vertex.label.trim());
        }
    }
    return [...labels].sort((a, b) => a.localeCompare(b));
}

// References use the same sink and trimmed, case-sensitive label as graph normalization.
export function affectedReferences(draft, itemId) {
    const labelsBySink = new Map();
    for (const { table, sink } of sinkMappings(draft)) {
        for (const vertex of sink.children) {
            if (vertex.kind !== 'vertex' || !vertex.label.trim()) continue;
            if (![table.id, sink.id, vertex.id].includes(itemId)) continue;
            if (!labelsBySink.has(sink.name)) labelsBySink.set(sink.name, new Set());
            labelsBySink.get(sink.name).add(vertex.label.trim());
        }
    }
    const references = [];
    for (const { table, sink } of sinkMappings(draft)) {
        const labels = labelsBySink.get(sink.name);
        if (!labels || table.id === itemId || sink.id === itemId) continue;
        for (const edge of sink.children) {
            if (edge.kind !== 'edge') continue;
            const endpoints = ['from', 'to'].filter((side) => labels.has(edge[side].label.trim()));
            if (endpoints.length) {
                references.push({
                    id: edge.id,
                    label: edge.label,
                    table: table.name,
                    sink: sink.name,
                    endpoints,
                });
            }
        }
    }
    return references;
}

export function renameDraftVertex(draft, id, label, references = []) {
    const byEdge = new Map(references.map((reference) => [reference.id, reference.endpoints]));
    function rename(item) {
        if (item.id === id) return { ...item, label };
        const endpoints = byEdge.get(item.id);
        if (endpoints) {
            return {
                ...item,
                ...Object.fromEntries(endpoints.map((side) => [side, { ...item[side], label }])),
            };
        }
        return item.children.length ? { ...item, children: item.children.map(rename) } : item;
    }
    return rename(draft);
}

// The draft stores IDs and form-only fields. This adapter emits the standard mapping shape.
export function validateDraft(draft) {
    const errors = [];
    let mappingCount = 0;
    const issue = (id, field, path, message) => errors.push({ id, field, path, message });
    function name(item, field, path, value, optional = false) {
        if (optional && value === '') return;
        const error = mappingNameError(value);
        if (error) issue(item.id, field, path, error);
    }
    function strings(item, field, path, values) {
        values.forEach((value, index) => {
            if (typeof value !== 'string' || !value.trim()) {
                issue(
                    item.id,
                    `${field}.${index}`,
                    `${path}[${index}]`,
                    'Enter a nonempty string or remove this row.',
                );
            }
        });
        return values;
    }
    name(draft, 'target_schema', 'target_schema', draft.target_schema, true);
    if (!draft.children.length)
        issue(draft.id, 'tables', 'tables', 'Add a table to start the mapping.');
    if (draft.children.length > LIMITS.tables) {
        issue(
            draft.id,
            'tables',
            'tables',
            `Keep the mapping to ${LIMITS.tables} tables or fewer.`,
        );
        return { errors, mapping: null };
    }
    const tables = draft.children.map((table, i) => {
        const path = `tables[${i}]`;
        name(table, 'name', `${path}.name`, table.name);
        const seen = new Set();
        const sinks = table.children.map((sink) => {
            const sinkPath = `${path}.sinks[${JSON.stringify(sink.name)}]`;
            name(sink, 'name', sinkPath, sink.name);
            if (isUnsafeMappingKey(sink.name))
                issue(
                    sink.id,
                    'name',
                    sinkPath,
                    'Choose a different sink name. This key is reserved.',
                );
            if (seen.has(sink.name))
                issue(sink.id, 'name', sinkPath, 'Use a unique sink name within this table.');
            seen.add(sink.name);
            if (!sink.children.length) {
                issue(sink.id, 'mappings', sinkPath, 'Add a vertex or an edge to this sink.');
            }
            const vertex = [],
                edges = [];
            for (const item of sink.children) {
                const group = item.kind === 'vertex' ? vertex : edges;
                const itemPath = `${sinkPath}.${item.kind === 'vertex' ? 'vertex' : 'edges'}[${group.length}]`;
                name(item, 'label', `${itemPath}.label`, item.label);
                const properties = strings(
                    item,
                    'properties',
                    `${itemPath}.properties`,
                    item.properties,
                );
                if (item.kind === 'vertex') {
                    vertex.push({
                        label: item.label,
                        id_column: strings(
                            item,
                            'id_column',
                            `${itemPath}.id_column`,
                            item.id_column,
                        ),
                        properties,
                    });
                } else {
                    const endpoint = (side) => {
                        const { label, id_column } = item[side];
                        name(item, `${side}.label`, `${itemPath}.${side}.label`, label);
                        return {
                            label,
                            id_column: strings(
                                item,
                                `${side}.id_column`,
                                `${itemPath}.${side}.id_column`,
                                id_column,
                            ),
                        };
                    };
                    edges.push({
                        label: item.label,
                        from: endpoint('from'),
                        to: endpoint('to'),
                        properties,
                    });
                }
                mappingCount++;
            }
            return [
                sink.name,
                { ...(vertex.length && { vertex }), ...(edges.length && { edges }) },
            ];
        });
        if (table.refresh_source !== null && typeof table.refresh_source !== 'boolean') {
            issue(
                table.id,
                'refresh_source',
                `${path}.refresh_source`,
                'Choose an omitted, true, or false refresh flag.',
            );
        }
        if (table.sql !== null && typeof table.sql !== 'string') {
            issue(table.id, 'sql', `${path}.sql`, 'Enter source SQL as text.');
        }
        return {
            name: table.name,
            primary_keys: strings(
                table,
                'primary_keys',
                `${path}.primary_keys`,
                table.primary_keys,
            ),
            ...(table.sql !== null && { sql: table.sql }),
            ...(table.refresh_source !== null && { refresh_source: table.refresh_source }),
            ...(sinks.length && { sinks: Object.fromEntries(sinks) }),
        };
    });
    if (draft.children.length && !mappingCount) {
        issue(draft.id, 'tables', 'tables', 'Add at least one vertex or edge in a graph sink.');
    }
    return {
        errors,
        mapping: errors.length
            ? null
            : { ...(draft.target_schema !== '' && { target_schema: draft.target_schema }), tables },
    };
}
