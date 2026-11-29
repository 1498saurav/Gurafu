import { el } from '../../shared/dom.js';
import { designMappings } from '../../domain/design-model.js';

function field(parent, label, value, { multiline = false, required = false } = {}) {
    const wrapper = el('label', parent, label, 'design-field');
    const input = el(multiline ? 'textarea' : 'input', wrapper);
    input.value = value ?? '';
    input.required = required;
    if (multiline) input.rows = 3;
    return input;
}

function choices(parent, label, values, current) {
    const wrapper = el('label', parent, label, 'design-field');
    const select = el('select', wrapper);
    for (const [value, text] of values) {
        el('option', select, text).value = value;
    }
    select.value = current;
    return select;
}

function collapse(parent, title, key, opened) {
    const details = el('details', parent, null, 'design-disclosure');
    el('summary', details, title);
    details.dataset.disclosure = key;
    details.open = opened.has(key);
    details.ontoggle = () => {
        if (!details.isConnected) return;
        if (details.open) opened.add(key);
        else opened.delete(key);
    };
    return details;
}

function loadWhenOpened(detail, mount) {
    if (detail.open) mount();
    else
        detail.addEventListener('toggle', function onOpen() {
            if (!detail.open || !detail.isConnected) return;
            detail.removeEventListener('toggle', onOpen);
            mount();
        });
}

function saveForm(parent, submit, text = 'Save mapping', afterControls) {
    const form = el('form', parent, null, 'design-form');
    const error = el('p', form, null, 'design-error');
    error.setAttribute('role', 'alert');
    function finish() {
        form.append(error);
        const button = el('button', form, text, 'primary');
        button.type = 'submit';
        afterControls?.(form);
    }
    form.onsubmit = (event) => {
        event.preventDefault();
        try {
            const focused = form.contains(document.activeElement);
            const disclosure = form.closest('[data-disclosure]')?.dataset.disclosure;
            submit();
            if (focused && !form.isConnected && disclosure) {
                document
                    .querySelector(
                        `#details [data-disclosure="${CSS.escape(disclosure)}"] > summary`,
                    )
                    ?.focus();
            }
        } catch (failure) {
            error.textContent = failure.message;
        }
    };
    return { form, finish };
}

function setChanged(object, key, value, initial, convert = (input) => input) {
    if (value !== initial) {
        const output = convert(value);
        if (output === undefined) delete object[key];
        else object[key] = output;
    }
}

function listField(parent, label, values) {
    if (
        values != null &&
        (!Array.isArray(values) ||
            values.some((value) => typeof value !== 'string' || /[\r\n]/.test(value)))
    ) {
        el(
            'p',
            parent,
            `${label} uses structured values. Edit this field in YAML source.`,
            'muted',
        );
        return () => {};
    }
    const initial = (values ?? []).join('\n');
    const input = field(parent, `${label} (one per line)`, initial, { multiline: true });
    return (object, key) =>
        setChanged(object, key, input.value, initial, (text) =>
            text.split('\n').filter((value) => value.trim()),
        );
}

function tableEditor(parent, { table, model, onSave, onDelete }) {
    const original = table?.value ?? {};
    const { form, finish } = saveForm(
        parent,
        () => {
            const candidate = { ...original };
            if (name.value !== (original.name ?? '')) candidate.name = name.value.trim();
            keys(candidate, 'primary_keys');
            setChanged(candidate, 'sql', sql.value, initialSql);
            setChanged(candidate, 'refresh_source', refresh.value, initialRefresh, (value) =>
                value ? value === 'true' : undefined,
            );
            onSave(candidate, source?.value);
        },
        table ? 'Save source table' : 'Add source table',
        table &&
            ((container) => {
                const remove = el('button', container, 'Delete source table');
                remove.type = 'button';
                remove.onclick = () => onDelete(table.id);
            }),
    );
    const source = table
        ? null
        : choices(
              form,
              'Source document',
              model.sources.map((item) => [item.id, item.filename]),
              model.sources[0].id,
          );
    const name = field(form, 'Source table name', original.name, { required: true });
    const keys = listField(form, 'Primary keys', original.primary_keys);
    const initialSql = typeof original.sql === 'string' ? original.sql : '';
    const sql = field(form, 'Source SQL', initialSql, { multiline: true });
    const initialRefresh =
        typeof original.refresh_source === 'boolean' ? String(original.refresh_source) : '';
    const refresh = choices(
        form,
        'Refresh source',
        [
            ['', 'Omitted'],
            ['true', 'True'],
            ['false', 'False'],
        ],
        initialRefresh,
    );
    if (original.sql != null && typeof original.sql !== 'string') {
        el('p', form, 'Source SQL has an unsupported value. Edit it in YAML source.', 'muted');
        sql.disabled = true;
    }
    if (original.refresh_source != null && typeof original.refresh_source !== 'boolean') {
        el(
            'p',
            form,
            'The refresh flag has an unsupported value. Edit it in YAML source.',
            'muted',
        );
        refresh.disabled = true;
    }
    finish();
}

export function createDesignInspector(state, actions) {
    const opened = new Set();
    function render(parent) {
        const { model, graph, selected } = state;
        const prefix = selected?.id ?? 'workspace';
        if (selected && graph) {
            const isNode = selected.kind === 'node';
            const item = (isNode ? graph.nodes : graph.edges).find(({ id }) => id === selected.id);
            const identity = collapse(
                parent,
                isNode ? 'Entity details' : 'Relationship details',
                `${prefix}-details`,
                opened,
            );
            if (isNode) {
                const annotations = model.annotations[item.id] ?? {};
                const { form, finish } = saveForm(
                    identity,
                    () =>
                        actions.updateNode(item.id, {
                            name: name.value,
                            description: description.value,
                            propertyTypes: types.value,
                        }),
                    'Save entity',
                );
                const name = field(form, 'Entity name', item.label, { required: true });
                const description = field(
                    form,
                    'Description (workspace only)',
                    annotations.description,
                    { multiline: true },
                );
                const types = field(
                    form,
                    'Property data types (workspace only)',
                    annotations.propertyTypes,
                    { multiline: true },
                );
                types.placeholder = 'amount: decimal';
                finish();
            } else {
                const { form, finish } = saveForm(
                    identity,
                    () =>
                        actions.editEdge(item.id, {
                            name: name.value,
                            source: source.value,
                            target: target.value,
                        }),
                    'Save relationship',
                );
                const entities = graph.nodes.map((node) => [node.id, node.label]);
                const name = field(form, 'Relationship name', item.label, { required: true });
                const source = choices(form, 'Source entity', entities, item.source);
                const target = choices(form, 'Target entity', entities, item.target);
                finish();
            }

            const mappings = designMappings(model, graph.sink, selected);
            const section = collapse(parent, 'Mapping configuration', `${prefix}-mappings`, opened);
            section.dataset.mappingFields = '';
            if (isNode) {
                if (!mappings.length)
                    el(
                        'p',
                        section,
                        'Add a vertex mapping to define this referenced entity.',
                        'muted',
                    );
                const add = el('button', section, 'Add vertex mapping');
                add.type = 'button';
                add.onclick = () => {
                    try {
                        actions.addVertexMapping(item.id);
                    } catch (error) {
                        el('p', section, error.message, 'design-error').setAttribute(
                            'role',
                            'alert',
                        );
                    }
                };
            }
            mappings.forEach((mapping, index) => {
                const value = mapping.value;
                const location = mapping.table.sourceId
                    ? mapping.table.value.name
                    : 'Needs source table';
                if (mappings.length > 1) {
                    const entry = collapse(
                        section,
                        `${location} · ${index + 1}`,
                        `${prefix}-mapping-${mapping.table.id}-${mapping.index}`,
                        opened,
                    );
                    loadWhenOpened(entry, () => mappingFields(entry));
                } else {
                    const entry = el('fieldset', section);
                    el('legend', entry, location);
                    mappingFields(entry);
                }
                function mappingFields(entry) {
                    const { form, finish } = saveForm(
                        entry,
                        () =>
                            actions.updateMapping(mapping, table.value, (original) => {
                                const candidate = { ...original };
                                if (isNode) ids(candidate, 'id_column');
                                else {
                                    candidate.from = { ...original.from };
                                    candidate.to = { ...original.to };
                                    sourceIds(candidate.from, 'id_column');
                                    targetIds(candidate.to, 'id_column');
                                }
                                properties(candidate, 'properties');
                                return candidate;
                            }),
                        'Save mapping',
                        isNode
                            ? (parent) => {
                                  const remove = el('button', parent, 'Remove vertex mapping');
                                  remove.type = 'button';
                                  remove.onclick = () =>
                                      actions.deleteVertexMapping(mapping, item, mappings.length);
                              }
                            : undefined,
                    );
                    const tables = model.tables.map((table) => [
                        table.id,
                        `${table.value.name} · ${model.sources.find(({ id }) => id === table.sourceId).filename}`,
                    ]);
                    const table = choices(
                        form,
                        'Source table',
                        [['unmapped', 'Unmapped'], ...tables],
                        mapping.table.id,
                    );
                    const ids = isNode
                        ? listField(form, 'Vertex ID columns', value.id_column)
                        : null;
                    const sourceIds = !isNode
                        ? listField(form, 'Source ID columns', value.from.id_column)
                        : null;
                    const targetIds = !isNode
                        ? listField(form, 'Target ID columns', value.to.id_column)
                        : null;
                    const properties = listField(
                        form,
                        isNode ? 'Properties' : 'Relationship properties',
                        value.properties,
                    );
                    finish();
                }
            });
        }
        const tables = collapse(parent, 'Source tables', 'source-tables', opened);
        const create = collapse(tables, 'New source table', 'new-table', opened);
        tableEditor(create, {
            model,
            onSave: (values, sourceId) => actions.addTable(values, sourceId),
        });
        for (const table of model.tables) {
            const source = model.sources.find(({ id }) => id === table.sourceId);
            const detail = collapse(
                tables,
                `${table.value.name} · ${source.filename}`,
                table.id,
                opened,
            );
            loadWhenOpened(detail, () =>
                tableEditor(detail, {
                    table,
                    model,
                    onSave: (value) => actions.updateTable(table.id, value),
                    onDelete: actions.deleteTable,
                }),
            );
        }
        const settings = collapse(parent, 'Graph sink', 'graph-sink', opened);
        const { form, finish } = saveForm(settings, () => actions.addSink(sink.value), 'Add sink');
        const sink = field(form, 'Sink name', '', { required: true });
        finish();
    }

    function focusMappings(parent) {
        const section = parent.querySelector('[data-mapping-fields]');
        if (section) {
            section.open = true;
            section.querySelector('summary').focus();
        }
    }
    return { render, focusMappings };
}
