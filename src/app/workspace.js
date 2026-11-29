import * as d3 from 'd3';
import sample from '../../example.yaml?raw';
import { $, el, notice, status, download, valueText } from '../shared/dom.js';
import { LIMITS } from '../domain/import-limits.js';
import { mergeMappings, sourceWarnings } from '../domain/mapping-bundle.js';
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
    designSinks,
    duplicateNode,
    exportDesignGraph,
    projectDesign,
    reconcileIdentities,
    reconnectEdge,
    reverseEdge,
    updateDesignMapping,
    updateEdge,
    updateNode,
    updateTable,
} from '../domain/design-model.js';
import { layoutGraph, refreshLayout } from '../features/graph/layout.js';
import { addGraphMarkers, createGraphRenderer } from '../features/graph/renderer.js';
import { createDesignInteractions } from '../features/graph/design-interactions.js';
import { createPanels } from '../features/inspector/panels.js';
import { createDesignInspector } from '../features/inspector/design-fields.js';
import { parse, prepareDocuments, prepareImport } from '../features/import/yaml-import.js';
import { createDesignYaml } from '../features/authoring/design-yaml.js';
import {
    forgetLocalDraft,
    hasLocalDraft,
    readLocalDraft,
    saveLocalDraft,
} from '../features/authoring/local-draft.js';
import { validateDesignYaml } from './validate-builder-mapping.js';
import { exportSvg } from '../features/graph/svg-export.js';

const sessionId = Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) =>
    part.toString(36),
).join('-');
let identitySequence = 0;
const newId = () => `${sessionId}-${++identitySequence}`;
const initial = createDesignModel(null, newId);
const state = {
    model: initial,
    original: null,
    saved: initial,
    graph: null,
    layout: null,
    selected: null,
    tab: 'nodes',
    issues: [],
    sink: 'neptune',
    design: false,
    cleanImport: false,
    generation: 0,
    dragged: new Set(),
    tool: 'move',
    spaceHeld: false,
    previousLayout: 'ENTERPRISE',
};
const HISTORY_LIMIT = 40;
const undoHistory = [];
const redoHistory = [];
const positions = new Map();
let importGeneration = 0;
let layoutPending = false;
let persist = false;
let saveTimer;
let importNotes = [];

const canvas = $('canvas');
const svg = d3.select('#graph');
const arrows = addGraphMarkers(svg, '');
const panMode = () => state.tool === 'pan' || state.spaceHeld;
const viewport = svg.append('g');
const zoom = d3
    .zoom()
    .scaleExtent([0.001, 4])
    .filter(
        (event) =>
            !event.target.closest('[data-graph-handle]') &&
            !canvas.classList.contains('connecting') &&
            (!event.ctrlKey || event.type === 'wheel') &&
            !event.button,
    )
    .clickDistance(4)
    .on('start', () => canvas.classList.add('panning'))
    .on('end', () => {
        canvas.classList.remove('panning');
        scheduleSave();
    })
    .on('zoom', (event) => {
        viewport.attr('transform', event.transform);
        $('zoomValue').textContent = `${Number((event.transform.k * 100).toFixed(1))}%`;
    });
svg.call(zoom).on('click', () => {
    if (!panMode()) select(null);
});
const { render, highlight, fit, stopLive, startLive, clearGraph } = createGraphRenderer({
    state,
    svg,
    viewport,
    zoom,
    panMode,
    select,
    arrows,
    canvas,
    search: $('search'),
    labels: $('labels'),
    reportStatus: status,
    onMove: scheduleSave,
});
const inspector = createDesignInspector(state, {
    updateNode: (id, change) => commit(updateNode(state.model, state.sink, id, change)),
    editEdge: (id, change) => commit(updateEdge(state.model, state.sink, id, change)),
    addVertexMapping: (id) => commit(addVertexMapping(state.model, state.sink, id)),
    deleteVertexMapping(mapping, node, count) {
        const impact =
            count > 1
                ? []
                : [
                      node.references.length
                          ? 'Connected relationships will still refer to this entity. Add a definition to complete its mapping.'
                          : 'The entity will leave the graph when its last vertex mapping is removed.',
                  ];
        confirmAction(
            `Remove a vertex mapping for “${node.label}”?`,
            impact,
            () => commit(deleteVertexMapping(state.model, state.sink, mapping)),
            'Remove mapping',
        );
    },
    updateMapping: (mapping, tableId, update) =>
        commit(updateDesignMapping(state.model, state.sink, mapping, tableId, update)),
    addTable: (value, sourceId) => commit(addTable(state.model, sourceId, value, newId)),
    updateTable: (id, value) => commit(updateTable(state.model, id, () => value)),
    deleteTable: (id) => {
        const table = state.model.tables.find((item) => item.id === id);
        confirmAction(
            `Delete source table “${table.value.name}”?`,
            [],
            () => commit(deleteTable(state.model, id)),
            'Delete table',
        );
    },
    addSink: (name) =>
        commit(addDesignSink(state.model, name), { sink: name.trim(), selection: null }),
});
const { renderList, renderDetails } = createPanels(state, select, inspector);
const design = createDesignInteractions({
    svg: svg.node(),
    viewport: viewport.node(),
    canvas,
    state,
    select,
    arrows,
    actions: {
        enableDesign: () => setWorkspaceMode(true),
        createNode(name, position) {
            const { model, id } = addNode(state.model, state.sink, name, newId);
            commit(model, { selection: { kind: 'node', id }, position: [id, position] });
        },
        createConnected(source, entity, name, position) {
            const node = addNode(state.model, state.sink, entity, newId);
            const edge = addEdge(node.model, state.sink, { name, source, target: node.id }, newId);
            commit(edge.model, {
                selection: { kind: 'node', id: node.id },
                position: [node.id, position],
            });
        },
        createEdge(change) {
            const { model, id } = addEdge(state.model, state.sink, change, newId);
            commit(model, { selection: { kind: 'edge', id } });
        },
        renameNode: (id, name) => commit(updateNode(state.model, state.sink, id, { name })),
        editEdge: (id, change) => commit(updateEdge(state.model, state.sink, id, change)),
        reverse: (id) => commit(reverseEdge(state.model, state.sink, id)),
        reconnect: (id, endpoint, node) =>
            commit(reconnectEdge(state.model, state.sink, id, endpoint, node)),
        duplicate(id) {
            const copy = duplicateNode(state.model, state.sink, id, newId);
            commit(copy.model, { selection: { kind: 'node', id: copy.id } });
        },
        remove: removeSelection,
        properties: () => inspector.focusMappings($('details')),
    },
});
const yaml = createDesignYaml({
    state,
    prepare: validateDesignYaml,
    confirm: confirmAction,
    apply(prepared, sourceId) {
        const model = createDesignModel(prepared.config, newId, state.model);
        if (sourceId && sourceId !== state.model.sources[0].id) model.scratch = state.model.scratch;
        commit(model, { updateDocuments: true });
    },
    exported() {
        state.saved = state.model;
        renderDraft();
        scheduleSave();
    },
});

function confirmAction(title, impact, action, label = 'Continue') {
    const dialog = $('design-dialog');
    $('design-dialog-title').textContent = title;
    const content = $('design-dialog-content');
    content.replaceChildren();
    if (impact.length) {
        const list = el('ul', content);
        for (const item of impact) el('li', list, item);
    }
    const error = el('p', content, null, 'design-error');
    error.setAttribute('role', 'alert');
    const controls = $('design-dialog-actions');
    controls.replaceChildren();
    const cancel = el('button', controls, 'Cancel');
    cancel.onclick = () => dialog.close();
    const accept = el('button', controls, label, 'primary');
    accept.onclick = () => {
        try {
            action();
            dialog.close();
        } catch (failure) {
            error.textContent = failure.message;
        }
    };
    dialog.showModal();
    cancel.focus();
}

function removeSelection(selection) {
    const { kind, id } = selection;
    const sink = state.sink;
    const model = state.model;
    const items = kind === 'node' ? state.graph.nodes : state.graph.edges;
    const item = items.find((entry) => entry.id === id);
    if (!item) return;
    const related =
        kind === 'node'
            ? state.graph.edges.filter((edge) => edge.source === id || edge.target === id)
            : [];
    confirmAction(
        `Delete ${kind === 'node' ? 'entity' : 'relationship'} “${item.label}”?`,
        related.map(
            (edge) =>
                `${edge.label} (${edge.sourceLabel} → ${edge.targetLabel}) will also be deleted.`,
        ),
        () => {
            if (model !== state.model || sink !== state.sink)
                throw new Error('The graph changed. Review the selection before deleting.');
            commit(kind === 'node' ? deleteNode(model, sink, id) : deleteEdge(model, sink, id), {
                selection: null,
            });
        },
        'Delete',
    );
}
function current() {
    return {
        model: state.model,
        selected: state.selected,
        sink: state.sink,
        original: state.original,
        cleanImport: state.cleanImport,
    };
}

function rememberPositions() {
    for (const node of state.layout?.nodes ?? []) {
        positions.set(node.id, { x: node.x, y: node.y, fx: node.fx, fy: node.fy });
    }
}

function projection(model, sink) {
    const graphs = new Map(designSinks(model).map((name) => [name, projectDesign(model, name)]));
    return {
        graph: (graphs.get(sink) ?? graphs.values().next().value).graph,
        issues: [...graphs.values()].flatMap((view) => view.issues),
    };
}

function commit(
    model,
    {
        selection = state.selected,
        position,
        sink = state.sink,
        updateDocuments = false,
        original = state.original,
    } = {},
) {
    if (model === state.model) return;
    const candidate = reconcileIdentities(model, newId);
    const view = projection(candidate, sink);
    undoHistory.push(current());
    if (undoHistory.length > HISTORY_LIMIT) undoHistory.shift();
    redoHistory.length = 0;
    if (positions.size > LIMITS.nodes * 3) {
        const retained = new Set(
            [...candidate.identities, ...undoHistory.flatMap(({ model }) => model.identities)].map(
                ({ id }) => id,
            ),
        );
        for (const id of positions.keys()) if (!retained.has(id)) positions.delete(id);
    }
    applyModel(
        {
            model: candidate,
            selected: selection,
            sink: view.graph.sink,
            original,
            cleanImport: false,
        },
        view,
        { position, updateDocuments },
    );
}

function applyModel(
    snapshot,
    view,
    { position, replace = false, updateDocuments = false, restoreView } = {},
) {
    design.cancel();
    rememberPositions();
    const wasSameSink = state.sink === snapshot.sink && !replace;
    const previous = wasSameSink ? state.layout : null;
    const resumeLayout = layoutPending;
    ++state.generation;
    layoutPending = false;
    stopLive();
    Object.assign(state, snapshot, view);
    if (
        state.selected &&
        !(state.selected.kind === 'node' ? state.graph.nodes : state.graph.edges).some(
            ({ id }) => id === state.selected.id,
        )
    )
        state.selected = null;
    renderWorkspace();
    if (updateDocuments || replace) yaml.documents({ reset: replace });
    else yaml.refresh();
    const mode = $('mode').value;
    if (replace && !restoreView) {
        positions.clear();
        state.dragged.clear();
        svg.interrupt().call(zoom.transform, d3.zoomIdentity);
    }
    if (restoreView) {
        const restored = restoreView.positions ?? {};
        for (const [id, point] of Object.entries(restored)) {
            if (Number.isFinite(point.x) && Number.isFinite(point.y)) positions.set(id, point);
        }
        const transform = restoreView.zoom;
        if (
            transform &&
            [transform.x, transform.y, transform.k].every(Number.isFinite) &&
            transform.k >= 0.001 &&
            transform.k <= 4
        ) {
            svg.interrupt().call(
                zoom.transform,
                d3.zoomIdentity.translate(transform.x, transform.y).scale(transform.k),
            );
        }
    }
    if (!state.graph.nodes.length) {
        state.layout = null;
        clearGraph();
        status(state.model.tables.length ? 'No entities in this sink' : 'Ready');
    } else if (
        (replace || (resumeLayout && !previous) || !wasSameSink) &&
        !position &&
        !restoreView
    ) {
        state.layout = null;
        clearGraph();
        arrange();
    } else {
        const priorIds = new Set(previous?.nodes.map(({ id }) => id) ?? []);
        const restored = new Map(
            state.graph.nodes
                .filter(({ id }) => !priorIds.has(id) && positions.has(id))
                .map(({ id }) => [id, positions.get(id)]),
        );
        if (position) restored.set(...position);
        state.layout = refreshLayout(
            state.graph,
            previous ?? {
                mode,
                spacing: Number($('spacing').value),
                nodes: [],
                edges: [],
            },
            restored,
        );
        render();
        startLive();
        if (!previous && !position && (!restoreView || !restored.size)) fit();
        status(state.issues.length ? 'Draft graph updated' : 'Graph updated');
        if (resumeLayout && previous) arrange();
    }
    scheduleSave();
}

function restoreHistory(from, to) {
    if (!state.design || !from.length) return;
    const snapshot = from.at(-1);
    const view = projection(snapshot.model, snapshot.sink);
    from.pop();
    to.push(current());
    applyModel(snapshot, view, { updateDocuments: true });
}

function renderWorkspace() {
    const graph = state.graph;
    const hasMappings = state.model.tables.length > 0;
    $('appendLabel').hidden = !hasMappings && !graph?.nodes.length;
    const sink = $('sink');
    sink.replaceChildren();
    const sinks = designSinks(state.model);
    for (const name of sinks) el('option', sink, name).value = name;
    sink.value = state.sink;
    sink.disabled = sinks.length === 1;
    $('schema').textContent =
        hasMappings || graph?.nodes.length
            ? `${valueText(graph.schema)} · ${state.model.sources.length} source file(s) · ${state.sink}`
            : 'Create an entity or import a mapping';
    const counts = graph
        ? [graph.tableCount, graph.nodes.length, graph.edges.length, graph.warnings.length]
        : ['—', '—', '—', '—'];
    $('metrics')
        .querySelectorAll('strong')
        .forEach((item, index) => (item.textContent = counts[index]));
    const imported = hasMappings ? sourceWarnings(designBundleForAppend(state.model)) : [];
    notice([...imported, ...importNotes, ...(graph?.warnings ?? [])].join(' · '));
    $('empty').hidden = Boolean(graph?.nodes.length);
    for (const id of ['export', 'svgExport', 'relayout', 'fit'])
        $(id).disabled = !graph?.nodes.length;
    renderList();
    renderDetails();
    design.update();
    renderValidation();
    renderDraft();
}

function renderValidation() {
    const panel = $('validation-panel');
    const count = state.issues.length;
    $('validation-toggle').textContent = count ? `Validation (${count})` : 'Validation';
    panel.replaceChildren();
    if (panel.hidden) return;
    if (!count) {
        el(
            'p',
            panel,
            state.graph?.nodes.length
                ? 'No mapping issues. YAML export also checks the import format.'
                : 'Add an entity or relationship to validate its mapping.',
        );
        return;
    }
    const list = el('ul', panel);
    const more = el('button', panel, 'Show more issues');
    let next = 0;
    function displayBatch() {
        const batch = state.issues.slice(next, next + 200);
        for (const issue of batch) appendIssue(issue);
        next += batch.length;
        more.hidden = next >= count;
    }
    more.onclick = displayBatch;
    displayBatch();
    function appendIssue(issue) {
        const button = el(
            'button',
            el('li', list),
            issue.sink === state.sink ? issue.message : `${issue.sink} · ${issue.message}`,
            'validation-link',
        );
        button.onclick = () => {
            if (issue.sink !== state.sink) switchSink(issue.sink);
            select({ kind: issue.kind, id: issue.id });
            inspector.focusMappings($('details'));
        };
    }
}

function renderDraft() {
    $('undo').disabled = !undoHistory.length;
    $('redo').disabled = !redoHistory.length;
    $('dirty').textContent =
        state.model !== state.saved
            ? 'Unsaved changes'
            : !persist && hasAnnotations()
              ? 'Workspace annotations in memory'
              : '';
    $('persist-draft').checked = persist;
    let exists = false;
    try {
        exists = hasLocalDraft();
    } catch (error) {
        $('draft-status').textContent = error.message;
    }
    $('restore-draft').disabled = $('forget-draft').disabled = !exists;
}

function scheduleSave() {
    if (!persist) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveDraft, 350);
}
function saveDraft() {
    if (!persist) return;
    clearTimeout(saveTimer);
    const transform = d3.zoomTransform(svg.node());
    try {
        saveLocalDraft({
            model: state.model,
            original: state.original,
            sink: state.sink,
            changed: state.model !== state.saved,
            selected: state.selected,
            mode: $('mode').value,
            spacing: $('spacing').value,
            zoom: { x: transform.x, y: transform.y, k: transform.k },
            positions: Object.fromEntries(
                (state.layout?.nodes ?? []).map(({ id, x, y }) => [id, { x, y }]),
            ),
        });
        $('draft-status').textContent = 'Draft saved in this browser.';
        renderDraft();
    } catch (error) {
        $('draft-status').textContent = `Draft could not be saved. ${error.message}`;
    }
}

function loadDraft() {
    const draft = readLocalDraft();
    const sink = designSinks(draft.model).includes(draft.sink)
        ? draft.sink
        : designSinks(draft.model)[0];
    const view = projection(draft.model, sink);
    persist = true;
    undoHistory.length = redoHistory.length = 0;
    state.saved = draft.changed ? draft.original : draft.model;
    if ([...$('mode').options].some((option) => option.value === draft.mode))
        $('mode').value = draft.mode;
    if (typeof draft.spacing === 'string') {
        $('spacing').value = draft.spacing;
        $('spacingValue').value = $('spacing').value;
    }
    const selected = ['node', 'edge'].includes(draft.selected?.kind) ? draft.selected : null;
    updateViewToggle();
    yaml.closeEdit();
    importNotes = [];
    applyModel(
        {
            model: draft.model,
            selected,
            sink,
            original: draft.original,
            cleanImport: false,
        },
        view,
        { replace: true, restoreView: draft },
    );
    $('draft-status').textContent = 'Saved draft restored.';
}

function setWorkspaceMode(designMode) {
    if (state.design === designMode) return;
    state.design = designMode;
    canvas.classList.toggle('design-mode', designMode);
    $('explore-mode').setAttribute('aria-pressed', String(!designMode));
    $('design-mode').setAttribute('aria-pressed', String(designMode));
    $('design-tools').inert = !designMode;
    $('design-tools').setAttribute('aria-hidden', String(!designMode));
    if (!designMode) {
        design.cancel();
        drawer('validation-panel', 'validation-toggle', false);
        drawer('draft-panel', 'workspace-options', false);
    }
    renderDetails();
    design.update();
    renderDraft();
    highlight();
    yaml.refresh();
}

function drawer(panel, toggle, open = $(panel).hidden) {
    $(panel).hidden = !open;
    $(toggle).setAttribute('aria-expanded', String(open));
}

async function arrange() {
    design.cancel();
    stopLive();
    const generation = ++state.generation;
    if (!state.graph?.nodes.length) return;
    layoutPending = true;
    status('Calculating layout…');
    try {
        const result = await layoutGraph(state.graph, {
            mode: $('mode').value,
            spacing: Number($('spacing').value),
        });
        if (generation !== state.generation) return;
        state.layout = result;
        state.dragged.clear();
        render();
        startLive();
        fit();
        status('Layout ready');
    } catch (error) {
        if (generation === state.generation) {
            notice(`Layout failed. ${error.message}`);
            status('Layout error');
        }
    } finally {
        if (generation === state.generation) layoutPending = false;
    }
}

function select(selection) {
    state.selected = selection;
    renderList();
    renderDetails();
    design.update();
    highlight();
    scheduleSave();
}

function switchSink(sink) {
    if (sink === state.sink) return;
    const view = projection(state.model, sink);
    applyModel({ ...current(), selected: null, sink }, view);
}

function loadImported(prepared) {
    const model = reconcileIdentities(createDesignModel(prepared.config, newId), newId);
    const sinks = designSinks(model);
    const sink = sinks.includes('neptune') ? 'neptune' : sinks[0];
    const view = projection(model, sink);
    yaml.closeEdit();
    undoHistory.length = redoHistory.length = 0;
    state.saved = model;
    importNotes = prepared.notes ?? [];
    applyModel({ model, selected: null, sink, original: model, cleanImport: true }, view, {
        replace: true,
    });
}

function hasAnnotations() {
    return Object.values(state.model.annotations).some(
        ({ description, propertyTypes }) => description || propertyTypes,
    );
}

function withReplacement(action) {
    if (state.model !== state.saved || (!persist && hasAnnotations()) || yaml.changedSource()) {
        confirmAction(
            'Replace the current workspace?',
            ['Current graph changes and unapplied YAML will be discarded.'],
            action,
            'Replace workspace',
        );
    } else action();
}

async function importFiles(files, append) {
    const generation = ++importGeneration;
    const before = state.model;
    try {
        const existing = append
            ? { filename: 'workspace.yaml', config: designBundleForAppend(before) }
            : null;
        const prepared = await prepareImport(files, existing, append ? importNotes : []);
        if (generation !== importGeneration) return;
        if (before !== state.model && append)
            throw new Error('The workspace changed during import. Try adding the files again.');
        if (append) {
            const previousSources = new Set(before.sources.map(({ id }) => id));
            const incoming = {
                ...prepared.config,
                ontology_sources: prepared.config.ontology_sources.filter(
                    ({ id }) => !previousSources.has(id),
                ),
                tables: prepared.config.tables.filter(
                    ({ ontology_source_id }) => !previousSources.has(ontology_source_id),
                ),
            };
            const documents = [{ config: incoming, filename: 'added.yaml' }];
            if (state.original)
                documents.unshift({
                    config: designBundleForAppend(state.original),
                    filename: 'original.yaml',
                });
            const original = reconcileIdentities(
                createDesignModel(mergeMappings(documents), newId),
                newId,
            );
            const model = createDesignModel(prepared.config, newId, before, true);
            importNotes = prepared.notes;
            commit(model, { original, updateDocuments: true });
            if (before === state.saved) {
                state.saved = state.model;
                state.cleanImport = true;
                yaml.refresh();
                renderDraft();
            }
        } else withReplacement(() => loadImported(prepared));
    } catch (error) {
        if (generation === importGeneration) {
            notice(`Import failed. ${error.message}`);
            status('Import error');
        }
    }
}

function changeLayout() {
    if ($('mode').value !== 'LIVE') state.previousLayout = $('mode').value;
    updateViewToggle();
    arrange();
}
function updateViewToggle() {
    $('liveView').setAttribute('aria-pressed', String($('mode').value === 'LIVE'));
}
function updateTool() {
    canvas.dataset.tool = panMode() ? 'pan' : 'move';
    $('moveTool').setAttribute('aria-pressed', String(!panMode()));
    $('panTool').setAttribute('aria-pressed', String(panMode()));
}
function setTool(tool) {
    state.tool = tool;
    updateTool();
}

$('moveTool').onclick = () => setTool('move');
$('panTool').onclick = () => setTool('pan');
$('liveView').onclick = () => {
    $('mode').value = $('mode').value === 'LIVE' ? state.previousLayout : 'LIVE';
    changeLayout();
};
$('import-yaml').onclick = $('empty-import').onclick = () => $('file').click();
$('appendLabel').onclick = () => $('appendFile').click();
$('file').onchange = $('appendFile').onchange = (event) => {
    const files = [...event.target.files];
    event.target.value = '';
    if (files.length) importFiles(files, event.target.id === 'appendFile');
};
$('example').onclick = () => {
    ++importGeneration;
    try {
        const prepared = prepareDocuments([{ config: parse(sample), filename: 'example.yaml' }]);
        withReplacement(() => loadImported(prepared));
    } catch (error) {
        notice(error.message);
    }
};
$('sink').onchange = () => switchSink($('sink').value);
$('mode').onchange = changeLayout;
$('spacing').oninput = () => {
    $('spacingValue').value = $('spacing').value;
};
$('spacing').onchange = arrange;
$('relayout').onclick = arrange;
$('fit').onclick = fit;
$('labels').onchange = highlight;
$('clear').onclick = () => select(null);
$('search').oninput = () => {
    renderList();
    highlight();
};
for (const [id, tab] of [
    ['entitiesTab', 'nodes'],
    ['edgesTab', 'edges'],
]) {
    $(id).onclick = () => {
        state.tab = tab;
        $('entitiesTab').setAttribute('aria-pressed', String(tab === 'nodes'));
        $('edgesTab').setAttribute('aria-pressed', String(tab === 'edges'));
        renderList();
    };
}
function scaleBy(factor) {
    const target = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? svg
        : svg.transition();
    target.call(zoom.scaleBy, factor);
}
$('plus').onclick = () => scaleBy(1.25);
$('minus').onclick = () => scaleBy(0.8);
$('export').onclick = () =>
    download(
        'ontology-graph.json',
        JSON.stringify(exportDesignGraph(state.model, state.sink), null, 2),
        'application/json',
    );
$('svgExport').onclick = () => {
    if (state.layout?.nodes.length) exportSvg(svg, viewport);
};
$('explore-mode').onclick = () => setWorkspaceMode(false);
$('design-mode').onclick = () => setWorkspaceMode(true);
$('undo').onclick = () => restoreHistory(undoHistory, redoHistory);
$('redo').onclick = () => restoreHistory(redoHistory, undoHistory);
$('validation-toggle').onclick = () => {
    drawer('validation-panel', 'validation-toggle');
    renderValidation();
};
$('workspace-options').onclick = () => drawer('draft-panel', 'workspace-options');
$('reset-graph').onclick = () =>
    confirmAction(
        'Reset the graph?',
        [
            'Clear all current entities, relationships and source mappings. This action can be undone.',
        ],
        () => {
            const blank = createDesignModel(null, newId);
            commit(blank, { selection: null, sink: designSinks(blank)[0], updateDocuments: true });
            yaml.closeEdit();
        },
        'Reset graph',
    );
$('persist-draft').onchange = () => {
    if ($('persist-draft').checked) {
        let existing;
        try {
            existing = hasLocalDraft();
        } catch (error) {
            $('persist-draft').checked = false;
            $('draft-status').textContent =
                `Browser draft storage is unavailable. ${error.message}`;
            return;
        }
        if (existing && !persist) {
            confirmAction(
                'Replace the saved browser draft?',
                ['This workspace will take the place of the saved copy.'],
                () => {
                    persist = true;
                    saveDraft();
                },
                'Save this draft',
            );
            $('persist-draft').checked = false;
        } else {
            persist = true;
            saveDraft();
        }
    } else {
        persist = false;
        clearTimeout(saveTimer);
        $('draft-status').textContent =
            'Automatic saving is off. You can restore or delete the last saved copy.';
    }
};
$('restore-draft').onclick = () => {
    try {
        withReplacement(loadDraft);
    } catch (error) {
        $('draft-status').textContent = `Draft could not be restored. ${error.message}`;
    }
};
$('forget-draft').onclick = () =>
    confirmAction(
        'Delete the saved browser draft?',
        [],
        () => {
            persist = false;
            clearTimeout(saveTimer);
            forgetLocalDraft();
            $('draft-status').textContent = 'Saved draft deleted.';
            renderDraft();
        },
        'Delete saved draft',
    );

const editTarget = (event) =>
    event.target?.closest?.('input, textarea, select, [contenteditable=true]');
window.addEventListener('keydown', (event) => {
    if (editTarget(event) || $('design-dialog').open) return;
    const key = event.key.toLowerCase();
    if (
        state.design &&
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        ['z', 'y'].includes(key)
    ) {
        event.preventDefault();
        if (key === 'y' || event.shiftKey) restoreHistory(redoHistory, undoHistory);
        else restoreHistory(undoHistory, redoHistory);
        return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (state.design && key === 'delete' && state.selected && !event.target?.closest('button')) {
        event.preventDefault();
        removeSelection(state.selected);
    }
    if (event.code === 'Space' && !event.target?.closest?.('button, [role=button]')) {
        event.preventDefault();
        state.spaceHeld = true;
        updateTool();
    } else if (key === 'v') setTool('move');
    else if (key === 'h') setTool('pan');
});
window.addEventListener('keyup', (event) => {
    if (event.code === 'Space' && state.spaceHeld) {
        state.spaceHeld = false;
        updateTool();
    }
});
window.addEventListener('blur', () => {
    state.spaceHeld = false;
    updateTool();
});
window.addEventListener('pagehide', saveDraft);
renderDraft();
yaml.documents();
