import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    addDesignSink,
    addEdge,
    addNode,
    addTable,
    createDesignModel,
    addVertexMapping,
    deleteEdge,
    deleteNode,
    deleteTable,
    deleteVertexMapping,
    designBundleForAppend,
    designDocument,
    designMappings,
    designSinks,
    duplicateNode,
    projectDesign,
    reconcileIdentities,
    reconnectEdge,
    reverseEdge,
    updateDesignMapping,
    updateEdge,
    updateNode,
    updateTable,
} from '../src/domain/design-model.js';
import { prepareGeneratedYaml } from '../src/features/authoring/generated-yaml.js';
import { parse, prepareDocuments } from '../src/features/import/yaml-import.js';

function setup(documents) {
    let next = 0;
    const id = () => `id-${++next}`;
    const config = documents && prepareDocuments(documents).config;
    const model = reconcileIdentities(createDesignModel(config, id), id);
    const reconcile = (candidate) => reconcileIdentities(candidate, id);
    return { model, id, reconcile };
}

const scratch = (model, kind, id, sink = 'neptune') => designMappings(model, sink, { kind, id })[0];

const reimport = (document) =>
    prepareDocuments([
        {
            config: parse(prepareGeneratedYaml(document, 'example.yaml').text),
            filename: 'example.yaml',
        },
    ]);

test('graph-first drafts retain positions-independent IDs and become normal YAML after mapping', () => {
    const { model, id } = setup();
    const a = addNode(model, 'neptune', '<example> 雪', id);
    const b = addNode(a.model, 'neptune', 'B', id);
    const relation = addEdge(
        b.model,
        'neptune',
        { name: 'contains', source: a.id, target: b.id },
        id,
    );
    assert.equal(projectDesign(relation.model, 'neptune').issues.length, 7);
    const draft = designDocument(relation.model, 'source-1');
    assert.equal(draft.tables[0].name, '');
    assert.throws(() => reimport(draft), /tables\[0\].name/);

    let ready = addTable(
        relation.model,
        'source-1',
        {
            name: 'synthetic',
            primary_keys: ['0', 'false'],
            sql: 'SELECT 1\nFROM example',
            refresh_source: false,
        },
        id,
    );
    const table = ready.tables[0].id;
    for (const entity of [a.id, b.id]) {
        ready = updateDesignMapping(
            ready,
            'neptune',
            scratch(ready, 'node', entity),
            table,
            (vertex) => ({
                ...vertex,
                id_column: ['0', 'false'],
                properties: ['null', 'amount:total'],
            }),
        );
    }
    ready = updateDesignMapping(
        ready,
        'neptune',
        scratch(ready, 'edge', relation.id),
        table,
        (edge) => ({
            ...edge,
            from: { ...edge.from, id_column: ['0', 'false'] },
            to: { ...edge.to, id_column: ['false'] },
        }),
    );
    const { graph, issues } = projectDesign(ready, 'neptune');
    assert.deepEqual(issues, []);
    assert.equal(graph.edges[0].id, relation.id);
    assert.equal(graph.edges[0].source, a.id);
    const imported = reimport(designDocument(ready, 'source-1')).graphs.get('neptune');
    assert.equal(imported.edges[0].source, '<example> 雪');
    assert.deepEqual(imported.nodes[0].definitions[0].idColumns, ['0', 'false']);
    assert.equal(imported.edges[0].refreshSource, false);
    assert.equal(imported.edges[0].sql, 'SELECT 1\nFROM example');
    assert.equal(relation.model.tables.length, 0);
});

const sources = [
    {
        filename: 'first.yaml',
        config: {
            target_schema: 'first',
            catalog: { enabled: false },
            tables: [
                {
                    name: 'one',
                    sql: 'SELECT synthetic',
                    custom: [0, false, null],
                    sinks: {
                        neptune: {
                            custom: { preserve: true },
                            vertex: [{ label: 'A', id_column: ['a'], custom: 'field' }],
                            edges: [
                                {
                                    label: 'links',
                                    from: { label: 'A', id_column: ['a'], extra: 0 },
                                    to: { label: 'B', id_column: ['b'] },
                                },
                            ],
                        },
                        other: { vertex: [{ label: 'A', id_column: ['key'] }] },
                    },
                },
            ],
        },
    },
    {
        filename: 'second.yaml',
        config: {
            target_schema: 'second',
            tables: [
                {
                    name: 'two',
                    sinks: {
                        neptune: {
                            vertex: [
                                { label: 'B', id_column: ['b'] },
                                { label: 'A', id_column: ['a'] },
                            ],
                        },
                    },
                },
            ],
        },
    },
];

test('cross-file edits retain unknown metadata, sink boundaries, repeated definitions and edge identity', () => {
    const { model, reconcile } = setup(sources);
    const before = projectDesign(model, 'neptune').graph;
    const a = before.nodes.find(({ label }) => label === 'A');
    const edge = before.edges[0];
    assert.equal(a.definitions.length, 2);
    const renamed = updateNode(model, 'neptune', a.id, {
        name: 'Renamed',
        description: 'private note',
    });
    const reversed = reverseEdge(renamed, 'neptune', edge.id);
    const graph = projectDesign(reversed, 'neptune').graph;
    assert.equal(graph.edges[0].id, edge.id);
    assert.equal(graph.edges[0].target, a.id);
    assert.equal(graph.edges[0].targetLabel, 'Renamed');
    assert.deepEqual(graph.edges[0].targetKeys, ['a']);
    assert.equal(projectDesign(reversed, 'other').graph.nodes[0].label, 'A');
    const document = designDocument(reversed, 'source-1');
    assert.deepEqual(document.catalog, { enabled: false });
    assert.deepEqual(document.tables[0].custom, [0, false, null]);
    assert.deepEqual(document.tables[0].sinks.neptune.custom, { preserve: true });
    assert.equal(document.tables[0].sinks.neptune.vertex[0].custom, 'field');
    assert.equal(document.tables[0].sinks.neptune.edges[0].to.extra, 0);
    assert.equal(document.tables[0].sql, 'SELECT synthetic');
    assert.equal(JSON.stringify(document).includes('private note'), false);
    const bundled = reimport(designDocument(reversed));
    assert.deepEqual(
        bundled.config.ontology_sources.map(({ filename }) => filename),
        ['first.yaml', 'second.yaml'],
    );
    assert.equal(bundled.graphs.get('neptune').edges[0].target, 'Renamed');
    const deleted = reconcile(deleteNode(reversed, 'neptune', a.id));
    assert.equal(projectDesign(deleted, 'neptune').graph.edges.length, 0);
    assert.equal(deleted.tables.length, 2);
    assert.equal(projectDesign(model, 'neptune').graph.edges[0].sourceLabel, 'A');
});

test('parallel and self relationships are explicit and accidental duplicates are rejected', () => {
    const { model, id, reconcile } = setup(sources);
    const { graph } = projectDesign(model, 'neptune');
    const [a, b] = graph.nodes;
    const operation = { source: a.id, target: b.id, name: 'links' };
    assert.throws(() => addEdge(model, 'neptune', operation, id), /already exists/);
    const parallel = addEdge(model, 'neptune', { ...operation, name: 'parallel' }, id);
    const loop = reconnectEdge(parallel.model, 'neptune', parallel.id, 'target', a.id);
    assert.equal(projectDesign(loop, 'neptune').graph.edges[1].target, a.id);
    assert.throws(
        () => updateEdge(parallel.model, 'neptune', parallel.id, { name: 'links' }),
        /already exists/,
    );
    const withoutLoop = reconcile(deleteEdge(loop, 'neptune', parallel.id));
    assert.equal(projectDesign(withoutLoop, 'neptune').graph.edges[0].id, graph.edges[0].id);
    assert.throws(() => updateNode(model, 'neptune', a.id, { name: 'B' }), /already exists/);
    assert.throws(
        () => reconnectEdge(model, 'neptune', graph.edges[0].id, 'target', 'missing'),
        /existing entity/,
    );
    const duplicate = duplicateNode(model, 'neptune', a.id, id);
    assert.equal(projectDesign(duplicate.model, 'neptune').graph.edges.length, 1);
    assert.equal(
        designMappings(duplicate.model, 'neptune', { kind: 'node', id: duplicate.id }).length,
        2,
    );
});

test('referenced-only, missing columns, unsupported properties and source tables have actionable diagnostics', () => {
    const fixture = structuredClone(sources[0]);
    fixture.config.tables[0].sinks.neptune.vertex[0].properties = [false];
    fixture.config.tables[0].sinks.neptune.edges[0].to.id_column = [];
    const { model } = setup([fixture]);
    const { graph, issues } = projectDesign(model, 'neptune');
    assert.ok(issues.some(({ message }) => message.includes('unsupported properties')));
    assert.ok(issues.some(({ message }) => message.includes('target ID columns')));
    const b = graph.nodes.find(({ label }) => label === 'B');
    assert.ok(
        issues.some(({ id, message }) => id === b.id && message.includes('vertex definition')),
    );
    const defined = addVertexMapping(model, 'neptune', b.id);
    assert.ok(
        projectDesign(defined, 'neptune').issues.some(
            ({ id, message }) => id === b.id && message.includes('source table'),
        ),
    );
    assert.throws(() => deleteTable(model, model.tables[0].id), /Move or remove/);
});

test('append keeps drafts and existing stable IDs and supports arbitrary safe sink names', () => {
    const { model, id, reconcile } = setup([sources[0]]);
    const added = addNode(model, 'neptune', 'Draft', id);
    const merged = prepareDocuments([
        { config: designBundleForAppend(added.model), filename: 'workspace.yaml' },
        sources[1],
    ]);
    const appended = reconcile(createDesignModel(merged.config, id, added.model, true));
    const before = projectDesign(added.model, 'neptune').graph;
    const after = projectDesign(appended, 'neptune').graph;
    assert.equal(before.edges[0].id, after.edges[0].id);
    assert.ok(after.nodes.some(({ id }) => id === added.id));
    assert.throws(() => addDesignSink(appended, 'constructor'), /different sink name/);
    const extra = addDesignSink(appended, 'toString');
    assert.ok(designSinks(extra).includes('toString'));
    assert.equal(projectDesign(extra, 'toString').graph.nodes.length, 0);
    const table = addTable(extra, 'source-2', { name: 'empty' }, id);
    const updated = updateTable(table, table.tables.at(-1).id, (value) => ({
        ...value,
        refresh_source: false,
    }));
    assert.equal(updated.tables.at(-1).value.refresh_source, false);
    assert.equal(
        deleteTable(updated, updated.tables.at(-1).id).tables.length,
        appended.tables.length,
    );
});

test('appending into a mixed-source model preserves table order and source edits keep unchanged IDs', () => {
    const { model, id, reconcile } = setup(sources);
    const intermediate = addTable(model, 'source-1', { name: 'later in first source' }, id);
    assert.deepEqual(
        intermediate.tables.map(({ sourceId }) => sourceId),
        ['source-1', 'source-1', 'source-2'],
    );
    const document = structuredClone(designDocument(intermediate));
    document.tables[0].sql = 'SELECT 2';
    const config = prepareDocuments([{ config: document, filename: 'super.yaml' }]).config;
    const edited = reconcile(createDesignModel(config, id, intermediate));
    const before = projectDesign(intermediate, 'neptune').graph;
    const after = projectDesign(edited, 'neptune').graph;
    assert.equal(after.edges[0].id, before.edges[0].id);
    assert.equal(after.edges[0].sql, 'SELECT 2');
    assert.equal(after.nodes[0].id, before.nodes[0].id);
    assert.equal(after.edges[0].tableId, before.edges[0].tableId);
});

test('prototype-looking but safe sink names use their own rows and serialize', () => {
    const { model, id } = setup();
    const sink = 'toString';
    const empty = addDesignSink(model, sink);
    const draft = addNode(empty, sink, 'A', id);
    assert.deepEqual(draft.model.scratch.edgeIds[sink], []);
    assert.equal(
        designDocument(draft.model, 'source-1').tables[0].sinks[sink].vertex[0].label,
        'A',
    );
    assert.match(prepareGeneratedYaml(designDocument(draft.model), 'draft.yaml').text, /toString/);
});

test('individual definitions can be added and removed without deleting related edges', () => {
    const { model, reconcile } = setup(sources);
    const before = projectDesign(model, 'neptune').graph;
    const node = before.nodes.find(({ label }) => label === 'A');
    const selection = { kind: 'node', id: node.id };
    const added = addVertexMapping(model, 'neptune', node.id);
    const mappings = designMappings(added, 'neptune', selection);
    assert.equal(mappings.length, node.definitions.length + 1);
    const removed = reconcile(
        mappings.reduce(
            (current, mapping) => deleteVertexMapping(current, 'neptune', mapping),
            added,
        ),
    );
    const { graph, issues } = projectDesign(removed, 'neptune');
    assert.equal(graph.edges[0].id, before.edges[0].id);
    assert.equal(graph.nodes.find(({ id }) => id === node.id).definitions.length, 0);
    assert.ok(
        issues.some(({ id, message }) => id === node.id && message.includes('vertex definition')),
    );
});
