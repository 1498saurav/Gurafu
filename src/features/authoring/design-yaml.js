import { $, el, download } from '../../shared/dom.js';
import { designBundleForAppend, designDocument } from '../../domain/design-model.js';
import { LIMITS } from '../../domain/import-limits.js';

const tokens =
    /(^(?:\s*#.*)|(?:^|\s)(?:[\w.-]+|"(?:\\.|[^"\\])*"|'(?:''|[^'])*')(?=\s*:)|"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|\b(?:true|false|null)\b)/gm;

function highlight(container, value = '') {
    // Large mappings remain readable without creating a DOM node per token.
    if (value.length > 250_000) {
        container.textContent = value;
        return;
    }
    const output = document.createDocumentFragment();
    let last = 0;
    for (const match of value.matchAll(tokens)) {
        output.append(value.slice(last, match.index));
        const text = match[0];
        const style = text.trimStart().startsWith('#')
            ? 'comment'
            : value
                    .slice(match.index + text.length)
                    .trimStart()
                    .startsWith(':')
              ? 'key'
              : 'value';
        el('span', output, text, `yaml-${style}`);
        last = match.index + text.length;
    }
    output.append(value.slice(last));
    container.replaceChildren(output);
}

export function createDesignYaml({ state, prepare, apply, exported, confirm }) {
    let result, controller, timer, edit, sourceChoice;
    let compare = false;
    const source = $('yaml-source');
    const preview = $('yaml-preview');
    const raw = $('yaml-input');
    const status = $('yaml-status');
    const shown = () => !$('yaml-panel').hidden;
    const changedSource = () => !!edit && raw.value !== edit.initial;
    const modelHasGraph = () => Boolean(state.graph?.nodes.length || state.model.tables.length);
    const jobs = () => {
        const allowVisualizationBundle = state.cleanImport && !state.design;
        const applicable = modelHasGraph();
        const valid = applicable && !state.issues.length;
        const superJob = {
            mapping: allowVisualizationBundle
                ? designBundleForAppend(state.model)
                : designDocument(state.model),
            filename: 'super-ontology.yaml',
            validate: valid || (applicable && allowVisualizationBundle),
        };
        const jobs = { super: superJob };
        if (shown() && source.value) {
            const item = state.model.sources.find(({ id }) => id === source.value);
            jobs.selected = {
                mapping: designDocument(state.model, source.value),
                filename: item.filename,
                validate: valid,
            };
        }
        if (shown() && compare && state.original) {
            const originalSource = state.original.sources.find(({ id }) => id === source.value);
            if (!source.value || originalSource) {
                jobs.original = {
                    mapping: designDocument(state.original, source.value),
                    filename: originalSource?.filename ?? superJob.filename,
                };
            }
        }
        return jobs;
    };

    function render() {
        const current = source.value ? result?.selected : result?.super;
        const ready =
            modelHasGraph() && !state.issues.length && Boolean(current?.text) && !current.error;
        const superReady =
            modelHasGraph() &&
            Boolean(result?.super?.text) &&
            !result.super.error &&
            (!state.issues.length || (state.cleanImport && !state.design));
        $('yamlExport').disabled = !superReady;
        $('yaml-copy').disabled = $('yaml-download').disabled = !ready;
        $('yaml-edit').hidden = !state.design;
        $('yaml-edit').disabled = !current?.text || Boolean(edit);
        $('yaml-compare').disabled = !state.original;
        $('yaml-original').hidden = !compare;
        const editing = state.design && Boolean(edit);
        $('yaml-edit-panel').hidden = !editing;
        source.disabled = editing;
        $('yaml-apply').disabled = Boolean(edit?.pending);
        if (!shown()) return;
        if (result) {
            highlight(preview, current?.text);
            if (compare)
                highlight(
                    $('yaml-original'),
                    result.original?.text ??
                        result.original?.error ??
                        'No original document for this selection.',
                );
        }
        status.textContent =
            edit?.error && editing
                ? edit.error
                : !result && modelHasGraph()
                  ? 'Updating YAML preview…'
                  : state.issues.length
                    ? `Draft · ${state.issues.length} mapping issues. Use Validation to resolve them before export.`
                    : current?.error
                      ? current.error
                      : result?.error
                        ? result.error
                        : ready
                          ? 'Validated for export'
                          : modelHasGraph()
                            ? 'Validating YAML…'
                            : 'Create or import a graph to generate a mapping.';
        preview.classList.toggle('yaml-pending', !result);
        preview.setAttribute('aria-busy', String(!result));
    }

    function refresh() {
        controller?.abort();
        clearTimeout(timer);
        result = null;
        render();
        if (!modelHasGraph() && !shown()) return;
        const generation = new AbortController();
        controller = generation;
        timer = setTimeout(
            async () => {
                try {
                    const next = await prepare(
                        { mode: 'preview', documents: jobs() },
                        generation.signal,
                    );
                    if (!generation.signal.aborted) result = next;
                } catch (error) {
                    if (!generation.signal.aborted) result = { error: error.message };
                }
                if (!generation.signal.aborted) render();
            },
            shown() ? 150 : 230,
        );
    }

    function documents({ reset = false } = {}) {
        if (reset) sourceChoice = undefined;
        const previous =
            sourceChoice ?? (state.model.sources.length === 1 ? state.model.sources[0].id : '');
        source.replaceChildren();
        el('option', source, 'Super YAML (visualization bundle)').value = '';
        state.model.sources.forEach((item, index) => {
            const duplicates = state.model.sources.filter(
                ({ filename }) => filename === item.filename,
            );
            el(
                'option',
                source,
                duplicates.length > 1 ? `${item.filename} · ${index + 1}` : item.filename,
            ).value = item.id;
        });
        source.value = [...source.options].some((option) => option.value === previous)
            ? previous
            : '';
        refresh();
    }

    function closeEdit() {
        edit?.controller?.abort();
        edit = undefined;
        raw.value = '';
        render();
    }

    function exportYaml(generated, complete) {
        download(generated.filename, generated.text, 'application/yaml');
        if (complete) exported();
    }

    $('yamlExport').onclick = () => {
        if (!$('yamlExport').disabled) exportYaml(result.super, !state.issues.length);
    };
    $('yaml-download').onclick = () => {
        if (!$('yaml-download').disabled) {
            exportYaml(
                source.value ? result.selected : result.super,
                !source.value || state.model.sources.length === 1,
            );
        }
    };
    $('yaml-copy').onclick = async () => {
        if ($('yaml-copy').disabled) return;
        try {
            await navigator.clipboard.writeText(
                (source.value ? result.selected : result.super).text,
            );
            status.textContent = 'YAML copied.';
        } catch (error) {
            status.textContent = `Clipboard unavailable. Export the YAML instead. ${error.message}`;
        }
    };
    $('yaml-toggle').onclick = () => {
        $('yaml-panel').hidden = shown();
        $('yaml-toggle').setAttribute('aria-expanded', String(shown()));
        if (shown()) refresh();
    };
    source.onchange = () => {
        sourceChoice = source.value;
        refresh();
    };
    $('yaml-compare').onclick = () => {
        compare = !compare;
        $('yaml-compare').setAttribute('aria-pressed', String(compare));
        refresh();
    };
    $('yaml-edit').onclick = () => {
        const generated = source.value ? result.selected : result.super;
        edit = { version: state.model, source: source.value, initial: generated.text };
        raw.value = generated.text;
        render();
        raw.focus();
    };
    $('yaml-cancel').onclick = () => {
        if (changedSource()) confirm('Discard unapplied YAML changes?', [], closeEdit);
        else closeEdit();
    };
    $('yaml-apply').onclick = async () => {
        if (!edit || edit.pending) return;
        if (state.model !== edit.version) {
            edit.error =
                'The graph changed during this edit. Copy your changes, cancel, then reopen the current source.';
            render();
            return;
        }
        if (raw.value.length > LIMITS.fileBytes) {
            edit.error = 'YAML exceeds the 5 MiB file limit.';
            render();
            return;
        }
        const editing = edit;
        const job = new AbortController();
        edit.controller = job;
        edit.error = '';
        edit.pending = true;
        render();
        try {
            const documents = edit.source
                ? state.model.sources.map(({ id, filename }) => ({
                      filename,
                      ...(id !== edit.source && {
                          config: designDocument(
                              { ...state.model, scratch: { value: { sinks: {} } } },
                              id,
                          ),
                      }),
                  }))
                : [{ filename: 'super-ontology.yaml' }];
            const candidate = await prepare(
                { mode: 'source', bundle: !edit.source, documents, text: raw.value },
                job.signal,
            );
            if (job.signal.aborted) return;
            if (editing.version !== state.model || !state.design)
                throw new Error(
                    'The workspace changed while validating. Review the current graph before applying.',
                );
            apply(candidate, editing.source);
            closeEdit();
        } catch (error) {
            if (!job.signal.aborted) editing.error = error.message;
        } finally {
            if (edit === editing) {
                edit.pending = false;
                render();
            }
        }
    };
    raw.oninput = () => {
        if (edit?.pending) {
            edit.controller.abort();
            edit.pending = false;
            render();
        }
    };
    return { documents, refresh, closeEdit, changedSource };
}
