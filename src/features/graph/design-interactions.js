import { pointer } from 'd3';
import { $, el } from '../../shared/dom.js';

const selectionOf = (target) => {
    const node = target.closest('[data-node]');
    if (node) return { kind: 'node', id: node.dataset.node };
    const edge = target.closest('[data-edge]');
    if (edge) return { kind: 'edge', id: edge.dataset.edge };
};
const point = (event, element) => {
    const [x, y] = pointer(event, element);
    return { x, y };
};

export function createDesignInteractions({
    svg,
    viewport,
    canvas,
    state,
    select,
    actions,
    arrows,
}) {
    const editor = $('canvas-editor');
    const toolbar = $('canvas-actions');
    const feedback = $('canvas-feedback');
    let gesture, preview, contextual;
    let skipClick = 0;

    function report(message = '') {
        feedback.textContent = message;
        feedback.hidden = !message;
    }

    function closeEditor(restoreFocus = false) {
        const anchor = contextual;
        contextual = null;
        editor.hidden = true;
        editor.replaceChildren();
        if (restoreFocus)
            (anchor?.isConnected && anchor.checkVisibility() ? anchor : canvas).focus();
    }

    function endGesture() {
        if (!gesture) return;
        const id = gesture.pointerId;
        gesture = null;
        if (id != null && svg.hasPointerCapture(id)) svg.releasePointerCapture(id);
        preview?.remove();
        preview = null;
        canvas.classList.remove('connecting');
        report();
    }

    function cancel() {
        endGesture();
        closeEditor();
    }

    function run(action) {
        try {
            action();
        } catch (error) {
            report(error.message);
        }
    }

    function button(parent, text, action) {
        const control = el('button', parent, text);
        control.type = 'button';
        control.onclick = () => run(action);
        return control;
    }

    function graphPoint() {
        const rect = svg.getBoundingClientRect();
        return point(
            { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 },
            viewport,
        );
    }

    function editorAt(anchor) {
        const rect = canvas.getBoundingClientRect();
        const proposed =
            anchor?.clientX != null
                ? point(anchor, canvas)
                : {
                      x: rect.width / 2 + 20,
                      y: rect.height / 2 - 44,
                  };
        editor.style.left = `${Math.max(8, Math.min(proposed.x + 12, rect.width - editor.offsetWidth - 8))}px`;
        editor.style.top = `${Math.max(8, Math.min(proposed.y + 12, rect.height - editor.offsetHeight - 8))}px`;
    }

    function choose(form, title, options, value) {
        const label = el('label', form, title);
        const input = el('select', label);
        for (const node of options) {
            const option = el('option', input, node.label);
            option.value = node.id;
        }
        input.value = value ?? options[0]?.id ?? '';
        return input;
    }

    function open(title, fields, submit, anchor) {
        cancel();
        contextual = document.activeElement;
        editor.hidden = false;
        el('h2', editor, title);
        const form = el('form', editor);
        const inputs = fields.map(({ label, value, options }) => {
            if (options) return choose(form, label, options, value);
            const field = el('label', form, label);
            const input = el('input', field);
            input.value = value ?? '';
            input.required = true;
            input.maxLength = 256;
            return input;
        });
        const error = el('p', form, null, 'design-error');
        error.setAttribute('role', 'alert');
        const controls = el('div', form, null, 'design-actions');
        const save = el(
            'button',
            controls,
            fields.some(({ value }) => !value) ? 'Create' : 'Save',
            'primary',
        );
        save.type = 'submit';
        button(controls, 'Cancel', () => closeEditor(true));
        form.onsubmit = (event) => {
            event.preventDefault();
            try {
                submit(...inputs.map((input) => input.value));
                closeEditor();
                const active = state.selected;
                const attribute = active?.kind === 'edge' ? 'data-edge' : 'data-node';
                (
                    (active && svg.querySelector(`[${attribute}="${CSS.escape(active.id)}"]`)) ||
                    canvas
                ).focus();
            } catch (failure) {
                error.textContent = failure.message;
                editorAt(anchor);
            }
        };
        editorAt(anchor);
        inputs[0].focus();
        if (inputs[0].tagName === 'INPUT') inputs[0].select();
    }

    function createEntity(anchor, position = anchor ? point(anchor, viewport) : graphPoint()) {
        actions.enableDesign();
        open(
            'Create entity',
            [{ label: 'Entity name' }],
            (name) => actions.createNode(name, position),
            anchor,
        );
    }

    function edit(selection, anchor) {
        const { kind, id } = selection;
        if (kind === 'node') {
            const node = state.graph.nodes.find((item) => item.id === id);
            open(
                'Edit entity',
                [{ label: 'Entity name', value: node.label }],
                (name) => actions.renameNode(id, name),
                anchor,
            );
        } else {
            const edge = state.graph.edges.find((item) => item.id === id);
            open(
                'Edit relationship',
                [
                    { label: 'Relationship name', value: edge.label },
                    { label: 'Source entity', value: edge.source, options: state.graph.nodes },
                    { label: 'Target entity', value: edge.target, options: state.graph.nodes },
                ],
                (name, source, target) => actions.editEdge(id, { name, source, target }),
                anchor,
            );
        }
    }

    function addRelationship(source, anchor, target) {
        open(
            'Create relationship',
            [
                { label: 'Relationship name' },
                { label: 'Target entity', value: target, options: state.graph.nodes },
            ],
            (name, destination) => actions.createEdge({ name, source, target: destination }),
            anchor,
        );
    }

    function connectedEntity(source, position, anchor) {
        open(
            'Create connected entity',
            [{ label: 'Entity name' }, { label: 'Relationship name' }],
            (entity, relationship) =>
                actions.createConnected(source, entity, relationship, position),
            anchor,
        );
    }

    function drawPreview(destination) {
        const [from, to] =
            gesture.endpoint === 'source'
                ? [destination, gesture.origin]
                : [gesture.origin, destination];
        preview?.setAttribute('d', `M${from.x},${from.y} L${to.x},${to.y}`);
    }

    function start(handle, event) {
        cancel();
        const rect = handle.getBoundingClientRect();
        const center = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
        const mode = handle.dataset.graphHandle;
        const owner = handle.dataset.owner;
        const endpoint = handle.dataset.endpoint;
        const origin =
            mode === 'reconnect'
                ? (() => {
                      const sibling = [...handle.parentElement.children].find(
                          (item) => item !== handle,
                      );
                      return sibling
                          ? {
                                x: Number(sibling.getAttribute('cx')),
                                y: Number(sibling.getAttribute('cy')),
                            }
                          : point(center, viewport);
                  })()
                : point(center, viewport);
        gesture = {
            mode,
            owner,
            endpoint,
            origin,
            handle,
            clientX: event.clientX,
            clientY: event.clientY,
        };
        preview = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        preview.setAttribute('class', 'connection-preview graph-edit-control');
        preview.setAttribute('marker-end', `url(#${arrows.active})`);
        viewport.prepend(preview);
        drawPreview(point(center, viewport));
        canvas.classList.add('connecting');
        report(
            mode === 'connect'
                ? 'Choose an entity or an empty spot. Escape cancels.'
                : 'Choose an entity to reconnect. Escape cancels.',
        );
    }

    function finish(event, selectedTarget, hit) {
        const { mode, owner, endpoint, handle } = gesture;
        const target = selectedTarget?.kind === 'node' ? selectedTarget.id : null;
        const destination = event ? point(event, viewport) : graphPoint();
        endGesture();
        if (mode === 'reconnect') {
            if (target)
                run(() => {
                    actions.reconnect(owner, endpoint, target);
                    canvas.focus();
                });
            else {
                report('Drop the endpoint on an entity.');
                handle.focus();
            }
        } else if (target) addRelationship(owner, event, target);
        else if (!selectedTarget && (!hit || svg.contains(hit)))
            connectedEntity(owner, destination, event);
    }

    function update() {
        toolbar.replaceChildren();
        const selection = state.selected;
        toolbar.hidden = !state.design || !selection;
        if (toolbar.hidden) return;
        if (selection.kind === 'node') {
            button(toolbar, 'Add connected entity', () => {
                const node = state.layout?.nodes.find((item) => item.id === selection.id);
                const position = node
                    ? { x: node.x + node.width / 2 + 155, y: node.y }
                    : graphPoint();
                connectedEntity(selection.id, position);
            });
            button(toolbar, 'Connect to entity', () => addRelationship(selection.id));
            button(toolbar, 'Edit entity', () => edit(selection));
            button(toolbar, 'Properties', () => actions.properties());
            button(toolbar, 'Duplicate entity', () => actions.duplicate(selection.id));
            button(toolbar, 'Delete entity', () => actions.remove(selection));
        } else {
            button(toolbar, 'Edit relationship', () => edit(selection));
            button(toolbar, 'Reverse direction', () => actions.reverse(selection.id));
            button(toolbar, 'Reconnect', () => {
                const edge = state.graph.edges.find(({ id }) => id === selection.id);
                const options = state.graph.nodes;
                open(
                    'Reconnect relationship',
                    [
                        { label: 'Source entity', value: edge.source, options },
                        { label: 'Target entity', value: edge.target, options },
                    ],
                    (source, target) => actions.editEdge(edge.id, { source, target }),
                );
            });
            button(toolbar, 'Delete relationship', () => actions.remove(selection));
        }
    }

    svg.addEventListener('pointerdown', (event) => {
        const handle = event.target.closest('[data-graph-handle]');
        if (!handle) skipClick = 0;
        if (!state.design || !handle || event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        start(handle, event);
        gesture.pointerId = event.pointerId;
        svg.setPointerCapture(event.pointerId);
    });
    svg.addEventListener('pointermove', (event) => {
        if (!gesture) return;
        if (Math.hypot(event.clientX - gesture.clientX, event.clientY - gesture.clientY) >= 4)
            gesture.moved = true;
        drawPreview(point(event, viewport));
    });
    svg.addEventListener('pointerup', (event) => {
        if (gesture?.pointerId !== event.pointerId) return;
        const handle = gesture.handle;
        const hit = document.elementFromPoint(event.clientX, event.clientY);
        gesture.pointerId = null;
        svg.releasePointerCapture(event.pointerId);
        skipClick = performance.now() + 220;
        if (gesture.moved) finish(event, hit && selectionOf(hit), hit);
        else handle.focus();
    });
    svg.addEventListener('pointercancel', endGesture);
    svg.addEventListener(
        'click',
        (event) => {
            if (
                performance.now() < skipClick &&
                (event.target === svg || event.target.closest('[data-graph-handle]'))
            ) {
                event.stopImmediatePropagation();
                skipClick = 0;
                return;
            }
            if (!gesture) return;
            event.stopImmediatePropagation();
            const target = selectionOf(event.target);
            finish(event, target, event.target);
        },
        true,
    );
    svg.addEventListener(
        'keydown',
        (event) => {
            if (!state.design || !['Enter', ' '].includes(event.key)) return;
            const handle = event.target.closest('[data-graph-handle]');
            const selection = selectionOf(event.target);
            if (!handle && (!gesture || selection?.kind !== 'node')) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (handle) start(handle, event);
            else finish(null, selection);
        },
        true,
    );
    svg.addEventListener(
        'dblclick',
        (event) => {
            const selection = selectionOf(event.target);
            if (
                (selection && !state.design) ||
                (!state.design && state.graph?.nodes.length) ||
                event.target.closest('[data-graph-handle]')
            )
                return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (selection) edit(selection, event);
            else createEntity(event);
        },
        true,
    );
    svg.addEventListener('contextmenu', (event) => {
        const selection = selectionOf(event.target);
        if (!state.design && state.graph?.nodes.length) return;
        event.preventDefault();
        cancel();
        if (selection) select(selection);
        contextual = document.activeElement;
        editor.hidden = false;
        if (selection) {
            for (const control of toolbar.querySelectorAll('button'))
                button(editor, control.textContent, () => {
                    closeEditor();
                    control.click();
                });
        } else {
            button(editor, '+ Create entity', () => createEntity(event));
        }
        button(editor, 'Cancel', () => closeEditor(true));
        editorAt(event);
        editor.querySelector('button').focus();
    });
    canvas.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && (gesture || !editor.hidden)) {
            event.preventDefault();
            endGesture();
            closeEditor(true);
        }
        if (
            event.key === 'Enter' &&
            event.target === canvas &&
            (state.design || !state.graph?.nodes.length)
        ) {
            event.preventDefault();
            createEntity();
        }
    });

    $('create-entity').onclick = () => createEntity();
    $('create-first').onclick = () => createEntity();
    return { update, cancel };
}
