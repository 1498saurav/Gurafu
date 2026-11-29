import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    affectedReferences,
    createDraft,
    createDraftItem,
    duplicateDraftItem,
    endpointLabels,
    findDraftItem,
    renameDraftVertex,
    updateDraftItem,
    validateDraft,
} from '../src/domain/mapping-draft.js';
import { LIMITS } from '../src/domain/import-limits.js';
import { buildGraph } from '../src/domain/graph-model.js';
import { sourceWarnings } from '../src/domain/mapping-bundle.js';
import { prepareGeneratedYaml } from '../src/features/authoring/generated-yaml.js';
import { parse, prepareDocuments, prepareImport } from '../src/features/import/yaml-import.js';

const label = '日本語 "member": #';
const vertex = (id, value = label) => ({
    ...createDraftItem('vertex', id),
    label: value,
    id_column: ['account', '0'],
    properties: ['false', 'a:b'],
});
const edge = (id, target = label) => ({
    ...createDraftItem('edge', id),
    label: 'true',
    from: { label, id_column: ['account', '0'] },
    to: { label: target, id_column: ['0', 'tenant'] },
    properties: ['null', 'count'],
});
const sink = (id, name, children) => ({ ...createDraftItem('sink', id), name, children });
const table = (id, children) => ({
    ...createDraftItem('table', id),
    name: 'table',
    primary_keys: ['account', '0'],
    sql: "SELECT 'α'\nFROM demo\n\n",
    refresh_source: false,
    children,
});
const draft = () => ({
    ...createDraft(),
    filename: '../分岐 🐈.YML',
    target_schema: '0',
    children: [
        table(1, [sink(2, 'custom', [vertex(3), edge(4), edge(5, 'missing'), edge(6, 'missing')])]),
        {
            ...table(7, [
                sink(8, 'custom', [vertex(9), edge(10)]),
                sink(11, 'false', [vertex(12), edge(13)]),
            ]),
            sql: '',
        },
        { ...table(14, []), sql: null, refresh_source: null },
    ],
});

test('generated mapping round-trips through file import with all metadata and graph semantics', async () => {
    const { errors, mapping } = validateDraft(draft());
    assert.deepEqual(errors, []);
    const { text, filename } = prepareGeneratedYaml(mapping, draft().filename);
    assert.equal(filename, '分岐.yaml');
    assert.deepEqual(parse(text), mapping);
    assert.equal(mapping.target_schema, '0');
    assert.equal(mapping.tables[0].sql, "SELECT 'α'\nFROM demo\n\n");
    assert.equal(mapping.tables[0].refresh_source, false);
    assert.equal(mapping.tables[1].sql, '');
    for (const field of ['sql', 'refresh_source', 'sinks']) {
        assert.equal(Object.hasOwn(mapping.tables[2], field), false);
    }
    const file = new File([text], filename);
    const { config } = await prepareImport([file]);
    const { graphs } = prepareDocuments([{ config: parse(text), filename }]);
    for (const [sinkName, graph] of graphs) assert.deepEqual(buildGraph(config, sinkName), graph);
    assert.deepEqual([...graphs.keys()], ['custom', 'false']);
    assert.deepEqual(config.ontology_sources[0].metadata, { target_schema: '0' });
    assert.match(sourceWarnings(config)[0], /Repeated table names/);
    const graph = graphs.get('custom');
    assert.equal(graph.nodes.find((node) => node.id === label).definitions.length, 2);
    assert.equal(graph.nodes.find((node) => node.id === 'missing').definitions.length, 0);
    assert.deepEqual(graph.warnings, ['Referenced entity has no vertex definition: missing']);
    assert.equal(graph.edges.length, 4);
    assert.equal(graph.edges.filter(({ source, target }) => source === target).length, 2);
    assert.equal(graph.edges.filter(({ target }) => target === 'missing').length, 2);
    assert.deepEqual(graph.edges[0].sourceKeys, ['account', '0']);
    assert.deepEqual(graph.edges[0].targetKeys, ['0', 'tenant']);
    assert.deepEqual(graph.edges[0].properties, ['null', 'count']);
    assert.deepEqual(graph.nodes.find((node) => node.id === label).definitions[0].properties, [
        'false',
        'a:b',
    ]);
    assert.equal(graph.edges[0].sourceFile, filename);
    assert.equal(graphs.get('false').edges.length, 1);
});

test('draft errors carry field paths for empty fields, duplicate sinks and unsafe keys', () => {
    assert.equal(validateDraft(createDraft()).errors[0].path, 'tables');
    let invalid = updateDraftItem(draft(), 5, (item) => ({
        ...item,
        to: { label: '', id_column: [''] },
        properties: [0],
    }));
    invalid = updateDraftItem(invalid, 8, (item) => ({ ...item, name: '__proto__' }));
    invalid = updateDraftItem(invalid, 7, (item) => ({
        ...item,
        children: [...item.children, sink(15, '__proto__', [])],
    }));
    const { mapping, errors } = validateDraft(invalid);
    assert.equal(mapping, null);
    assert.deepEqual(
        errors.filter(({ id }) => id === 5).map(({ field }) => field),
        ['properties.0', 'to.label', 'to.id_column.0'],
    );
    assert.ok(errors.some(({ id, message }) => id === 8 && message.includes('reserved')));
    assert.ok(errors.some(({ id, message }) => id === 15 && message.includes('unique')));
    assert.ok(errors.some(({ id, field }) => id === 15 && field === 'mappings'));
});

test('reference changes are explicit, sink-scoped, across tables and preserve endpoint keys', () => {
    const initial = draft();
    assert.deepEqual(endpointLabels(initial, 'custom'), [label]);
    const references = affectedReferences(initial, 3);
    assert.deepEqual(
        references.map(({ id, endpoints }) => [id, endpoints]),
        [
            [4, ['from', 'to']],
            [5, ['from']],
            [6, ['from']],
            [10, ['from', 'to']],
        ],
    );
    assert.deepEqual(
        affectedReferences(initial, 1).map(({ id }) => id),
        [10],
    );
    assert.deepEqual(
        affectedReferences(initial, 2).map(({ id }) => id),
        [10],
    );
    const kept = renameDraftVertex(initial, 3, 'changed');
    assert.equal(findDraftItem(kept, 10).from.label, label);
    const propagated = renameDraftVertex(initial, 3, 'changed', references);
    assert.equal(findDraftItem(propagated, 10).to.label, 'changed');
    assert.deepEqual(findDraftItem(propagated, 10).to.id_column, ['0', 'tenant']);
    assert.equal(findDraftItem(propagated, 13).to.label, label);
    assert.equal(findDraftItem(propagated, 9).label, label);
    const removed = updateDraftItem(initial, 3, () => null);
    assert.equal(findDraftItem(removed, 3), undefined);
    assert.equal(findDraftItem(removed, 4).from.label, label);
    assert.equal(findDraftItem(initial, 3).label, label);
});

test('duplication gives independent stable IDs and leaves neighboring items unchanged', () => {
    const initial = draft();
    let nextId = 100;
    const copied = duplicateDraftItem(findDraftItem(initial, 2), () => nextId++);
    assert.equal(copied.id, 100);
    assert.deepEqual(
        copied.children.map(({ id }) => id),
        [101, 102, 103, 104],
    );
    copied.children[0].id_column.push('extra');
    assert.deepEqual(findDraftItem(initial, 3).id_column, ['account', '0']);
    assert.equal(
        updateDraftItem(initial, 900, () => null),
        initial,
    );
    assert.equal(updateDraftItem(initial, 3, () => null).children[1], initial.children[1]);
});

test('shared YAML boundary rejects malformed, oversized and unsafe input', async () => {
    for (const text of [
        'key: 1\nkey: 2',
        '!!js/function demo',
        'anchor: &x [1]\nreference: *x',
        'tables: []\n__proto__: unsafe',
        'x: [',
        'x: '.concat('é'.repeat(LIMITS.fileBytes / 2)),
    ]) {
        assert.throws(() => parse(text));
    }
    assert.throws(
        () => prepareGeneratedYaml({ sql: 'x'.repeat(LIMITS.fileBytes + 1) }, ''),
        /file limit/,
    );
    const oversized = { ...validateDraft(draft()).mapping };
    oversized.tables[0].primary_keys = Array(600).fill('é'.repeat(4600));
    const { text, filename } = prepareGeneratedYaml(oversized, '');
    await assert.rejects(prepareImport([new File([text], filename)]), /size limit/);
    const manyVertices = Array.from({ length: LIMITS.nodes + 1 }, (_, i) => ({
        label: `node-${i}`,
    }));
    const result = prepareGeneratedYaml(
        { tables: [{ name: 'table', sinks: { custom: { vertex: manyVertices } } }] },
        '',
    );
    await assert.rejects(prepareImport([new File([result.text], result.filename)]), /entity limit/);
});
