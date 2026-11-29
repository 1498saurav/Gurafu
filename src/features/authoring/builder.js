import { $, download, el } from '../../shared/dom.js';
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
} from '../../domain/mapping-draft.js';
import { sourceWarnings } from '../../domain/mapping-bundle.js';
import { mappingNameError } from '../../domain/graph-model.js';
import { renderDraftForm } from './draft-form.js';
import { createDraftDialog } from './draft-dialog.js';

const CHILD_KINDS = {
    mapping: ['table'],
    table: ['sink'],
    sink: ['vertex', 'edge'],
    vertex: [],
    edge: [],
};
const VALIDATION_DELAY = 250;

const displayName = (item) => {
    if (item.kind === 'mapping') return 'Mapping';
    return item.name || item.label || `Untitled ${item.kind}`;
};
const titleCase = (name) => name[0].toUpperCase() + name.slice(1);

export function createYamlBuilder({
    graphPreview,
    prepareMapping,
    openExplore,
    hasExploreMappings,
}) {
    const tree = $('builder-tree');
    const form = $('builder-form');
    const actions = $('builder-actions');
    const summary = $('builder-issues');
    const status = $('builder-status');
    const feedback = $('builder-feedback');
    const yaml = $('builder-yaml');
    const copy = $('builder-copy');
    const save = $('builder-download');
    const apply = $('builder-apply');
    const reset = $('builder-reset');
    const dialog = createDraftDialog();

    let draft = createDraft();
    let selected = draft.id;
    let nextId = 1;
    let timer;
    let validation;
    let prepared = null;
    let graphHasData = false;
    let issues = [];
    let dirty = false;
    let visible = false;
    let tab = 'graph';
    let treeButtons = new Map();
    let updateFeedback = () => {};
    const allocateId = () => nextId++;
    const selection = () => findDraftItem(draft, selected);

    function setTab(next) {
        tab = next;
        $('builder-graph-tab').setAttribute('aria-pressed', String(tab === 'graph'));
        $('builder-yaml-tab').setAttribute('aria-pressed', String(tab === 'yaml'));
        $('builder-graph-panel').hidden = tab !== 'graph';
        $('builder-yaml-panel').hidden = tab !== 'yaml';
        graphPreview.setVisible(visible && tab === 'graph');
    }

    function updateTree(item = draft) {
        const button = treeButtons.get(item.id);
        if (button.textContent !== displayName(item)) button.textContent = displayName(item);
        button.setAttribute('aria-current', String(item.id === selected));
        item.children.forEach(updateTree);
    }

    function renderTree() {
        tree.replaceChildren();
        treeButtons = new Map();
        function branch(parent, item, parentId) {
            const row = el('li', parent);
            const button = el('button', row, displayName(item), 'item');
            treeButtons.set(item.id, button);
            button.onclick = () => select(item.id, parentId);
            if (item.children.length) {
                const children = el('ul', row);
                item.children.forEach((child) => branch(children, child, item.id));
            }
        }
        branch(tree, draft, null);
        updateTree();
    }

    function parentOf(itemId, item = draft) {
        if (item.children.some(({ id }) => id === itemId)) return item;
        for (const child of item.children) {
            const parent = parentOf(itemId, child);
            if (parent) return parent;
        }
    }

    function showIssues() {
        updateFeedback(
            selection(),
            issues.filter(({ id }) => id === selected),
        );
        summary.replaceChildren();
        for (const issue of issues.slice(0, 40)) {
            const row = el('li', summary);
            const label = `${issue.severity === 'warning' ? 'Warning' : 'Error'} · ${issue.path}`;
            if (issue.id !== undefined) {
                const button = el('button', row, label);
                button.onclick = () => {
                    select(issue.id);
                    (
                        document.getElementById(`draft-${issue.id}-${issue.field}`) ??
                        $('builder-form-title')
                    ).focus();
                };
            } else {
                el('strong', row, label);
            }
            row.append(` ${issue.message}`);
        }
        if (issues.length > 40)
            el(
                'li',
                summary,
                `${issues.length - 40} more messages. Select an item to see its field feedback.`,
            );
        summary.hidden = !issues.length;
    }

    function setExportReady(ready) {
        for (const button of [copy, save, apply]) button.disabled = !ready;
    }

    async function validate() {
        const { errors, mapping } = validateDraft(draft);
        issues = errors;
        if (mapping) {
            const { signal } = (validation = new AbortController());
            try {
                const candidate = await prepareMapping(mapping, draft.filename, signal);
                if (signal.aborted) return;
                prepared = candidate;
                issues = [
                    ...draftWarnings(draft, candidate.graphs),
                    ...sourceWarnings(candidate.config).map((message) => ({
                        path: 'tables',
                        message,
                        severity: 'warning',
                    })),
                ];
            } catch (error) {
                if (signal.aborted) return;
                issues = [{ path: 'Mapping', message: error.message }];
            }
        }

        if (prepared) {
            graphPreview.setGraphs(prepared.graphs);
            yaml.value = prepared.text;
            status.textContent = issues.length ? 'YAML is valid with warnings.' : 'YAML is valid.';
        } else {
            status.textContent = graphHasData
                ? 'Draft is incomplete or invalid. The graph shows the last valid mapping.'
                : 'Draft is incomplete or invalid. Add valid mappings to preview YAML and the graph.';
        }
        graphHasData ||= Boolean(prepared);
        setExportReady(Boolean(prepared));
        showIssues();
    }

    function scheduleValidation() {
        dirty = true;
        reset.disabled = false;
        validation?.abort();
        prepared = null;
        yaml.value = '';
        issues = [];
        showIssues();
        feedback.textContent = '';
        setExportReady(false);
        status.textContent = graphHasData
            ? 'Checking draft. The graph may be out of date.'
            : 'Checking draft…';
        clearTimeout(timer);
        timer = setTimeout(validate, VALIDATION_DELAY);
    }

    function change(field, value) {
        draft = updateDraftItem(draft, selected, (item) => {
            const [key, nested] = field.split('.');
            const current = nested ? item[key][nested] : item[key];
            const next = typeof value === 'function' ? value(current) : value;
            return { ...item, [key]: nested ? { ...item[key], [nested]: next } : next };
        });
        updateTree();
        scheduleValidation();
    }

    function forestChanged(id) {
        renderTree();
        select(id);
        scheduleValidation();
    }

    function append(parentId, child) {
        draft = updateDraftItem(draft, parentId, (parent) => ({
            ...parent,
            children: [...parent.children, child],
        }));
        forestChanged(child.id);
        focusItemField();
    }

    function focusItemField() {
        (form.querySelector('input, button') ?? $('builder-form-title')).focus();
    }

    function showReferences(content, references) {
        const list = el('ul', content);
        for (const { label, table, sink, endpoints } of references) {
            el(
                'li',
                list,
                `${label || 'Untitled edge'} · ${table || 'Untitled table'} · ${sink || 'Untitled sink'} · ${endpoints.join(' and ')}`,
            );
        }
    }

    function rename(item) {
        const references = affectedReferences(draft, item.id);
        const modal = dialog(
            item.label ? 'Rename vertex' : 'Set vertex label',
            (content, action) => {
                const label = el('label', content, 'Vertex label');
                const input = el('input', label);
                input.value = item.label;
                const error = el('p', content, null, 'builder-field-message');
                error.id = 'builder-rename-error';
                error.setAttribute('role', 'alert');
                input.setAttribute('aria-describedby', error.id);
                if (references.length) {
                    el(
                        'p',
                        content,
                        'These endpoints currently use this label. Choose whether to update them.',
                    );
                    showReferences(content, references);
                }
                function commit(propagate) {
                    const problem = mappingNameError(input.value);
                    input.setAttribute('aria-invalid', String(Boolean(problem)));
                    error.textContent = problem ?? '';
                    if (problem) {
                        input.focus();
                        return false;
                    }
                    const links =
                        propagate && input.value.trim() !== item.label.trim() ? references : [];
                    draft = renameDraftVertex(draft, item.id, input.value, links);
                    updateTree();
                    scheduleValidation();
                    return true;
                }
                const save = action(references.length ? 'Keep endpoint labels' : 'Save label', () =>
                    commit(false),
                );
                if (references.length) action('Update listed endpoints', () => commit(true));
                else
                    input.onkeydown = (event) => {
                        if (event.key === 'Enter') save.click();
                    };
            },
        );
        const input = modal.querySelector('input');
        input.focus();
        input.select();
    }

    function remove(item, parent) {
        dialog(`Delete ${item.kind}?`, (content, action) => {
            el(
                'p',
                content,
                `Delete “${displayName(item)}”${item.children.length ? ' and the items it contains' : ''}?`,
            );
            const references = affectedReferences(draft, item.id);
            if (references.length) {
                el(
                    'p',
                    content,
                    'These edges will keep their labels. Endpoints may become referenced-only.',
                );
                showReferences(content, references);
            }
            action('Delete', () => {
                draft = updateDraftItem(draft, item.id, () => null);
                forestChanged(parent.id);
                queueMicrotask(() => treeButtons.get(parent.id).focus());
                return true;
            });
        });
    }

    function select(id, parentId) {
        selected = id;
        const item = selection();
        const parent = parentId === undefined ? parentOf(id) : findDraftItem(draft, parentId);
        updateTree();
        $('builder-form-title').textContent = titleCase(item.kind);
        actions.replaceChildren();
        for (const kind of CHILD_KINDS[item.kind]) {
            const button = el('button', actions, `Add ${kind}`);
            button.onclick = () => append(id, createDraftItem(kind, allocateId()));
        }
        if (parent) {
            if (item.kind !== 'sink') {
                const duplicate = el('button', actions, `Duplicate ${item.kind}`);
                duplicate.onclick = () => append(parent.id, duplicateDraftItem(item, allocateId));
            } else {
                const duplicate = el('button', actions, 'Duplicate sink');
                duplicate.onclick = () => {
                    const copy = duplicateDraftItem(item, allocateId);
                    copy.name = '';
                    append(parent.id, copy);
                };
            }
            const removeButton = el('button', actions, `Delete ${item.kind}`);
            removeButton.onclick = () => remove(selection(), parent);
        }
        const redraw = (field) => {
            select(id);
            document.getElementById(`draft-${id}-${field}`)?.focus();
        };
        updateFeedback = renderDraftForm(form, item, {
            change,
            redraw,
            rename: () => rename(selection()),
            labels: item.kind === 'edge' ? endpointLabels(draft, parent.name) : [],
        });
        showIssues();
    }

    reset.onclick = () => {
        if (!dirty) return;
        dialog('Discard this draft?', (content, action) => {
            el('p', content, 'This clears the session draft and its previews.');
            action('Discard draft', () => {
                clearTimeout(timer);
                validation?.abort();
                draft = createDraft();
                selected = draft.id;
                prepared = null;
                dirty = graphHasData = false;
                reset.disabled = true;
                yaml.value = feedback.textContent = '';
                graphPreview.reset();
                issues = [];
                renderTree();
                select(selected);
                validate();
                queueMicrotask(() => treeButtons.get(selected).focus());
                return true;
            });
        });
    };
    copy.onclick = async () => {
        const candidate = prepared;
        if (!candidate) return;
        try {
            await navigator.clipboard.writeText(candidate.text);
            if (candidate === prepared) feedback.textContent = 'YAML copied.';
        } catch {
            if (candidate !== prepared) return;
            setTab('yaml');
            yaml.focus();
            yaml.select();
            feedback.textContent =
                'Clipboard access is unavailable. Copy the selected YAML using your keyboard.';
        }
    };
    save.onclick = () => {
        if (prepared) download(prepared.filename, prepared.text, 'application/yaml');
    };
    apply.onclick = () => {
        const candidate = prepared;
        if (!candidate) return;
        if (!hasExploreMappings()) {
            openExplore(candidate);
            return;
        }
        dialog('Replace the Explore workspace?', (content, action) => {
            el(
                'p',
                content,
                'Explore will open the generated mapping in place of its currently loaded files. Your Builder draft stays available.',
            );
            action('Replace and open Explore', () => {
                if (prepared === candidate) {
                    queueMicrotask(() => openExplore(candidate));
                }
                return true;
            });
        });
    };
    $('builder-graph-tab').onclick = () => setTab('graph');
    $('builder-yaml-tab').onclick = () => setTab('yaml');
    renderTree();
    select(selected);
    validate();

    return {
        setVisible(next) {
            visible = next;
            graphPreview.setVisible(visible && tab === 'graph');
        },
    };
}

function draftWarnings(draft, graphs) {
    const warnings = [];
    const undefinedBySink = new Map(
        [...graphs].map(([name, graph]) => [
            name,
            new Set(graph.nodes.filter((node) => !node.definitions.length).map((node) => node.id)),
        ]),
    );
    for (const [i, table] of draft.children.entries()) {
        for (const sink of table.children) {
            let j = 0;
            for (const item of sink.children) {
                if (item.kind !== 'edge') continue;
                for (const side of ['from', 'to']) {
                    const label = item[side].label.trim();
                    if (undefinedBySink.get(sink.name)?.has(label)) {
                        warnings.push({
                            id: item.id,
                            field: `${side}.label`,
                            severity: 'warning',
                            path: `tables[${i}].sinks[${JSON.stringify(sink.name)}].edges[${j}].${side}.label`,
                            message: `Referenced entity has no vertex definition: ${label}`,
                        });
                    }
                }
                j++;
            }
        }
    }
    return warnings;
}
