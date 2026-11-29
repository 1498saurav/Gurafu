import { el } from '../../shared/dom.js';

const REFRESH_OPTIONS = [
    ['omit', 'Omit'],
    ['true', 'True'],
    ['false', 'False'],
];

export function renderDraftForm(form, item, { change, redraw, rename, labels }) {
    form.replaceChildren();
    const controls = new Map();

    function field(parent, title, key, tag = 'input', value = '') {
        const group = el('div', parent, null, 'builder-field');
        const label = el('label', group, title);
        const control = el(tag, group);
        const id = `draft-${item.id}-${key}`;
        label.htmlFor = control.id = id;
        if (tag === 'input') control.type = 'text';
        if (tag === 'textarea') control.rows = 5;
        if (tag !== 'select' && tag !== 'button') control.value = value;
        const feedback = el('p', group, null, 'builder-field-message');
        feedback.id = `${id}-message`;
        feedback.hidden = true;
        control.setAttribute('aria-describedby', feedback.id);
        controls.set(key, { control, feedback });
        return control;
    }

    function text(parent, title, key, value, tag) {
        const control = field(parent, title, key, tag, value);
        control.oninput = () => change(key, control.value);
        return control;
    }

    function list(parent, title, key, values) {
        const group = el('fieldset', parent);
        el('legend', group, title);
        for (const [i, value] of values.entries()) {
            const row = el('div', group, null, 'builder-list-row');
            const control = field(row, `${title} ${i + 1}`, `${key}.${i}`, 'input', value);
            control.oninput = () =>
                change(key, (current) =>
                    current.map((entry, index) => (index === i ? control.value : entry)),
                );
            const remove = el('button', row, 'Remove');
            remove.setAttribute('aria-label', `Remove ${title} ${i + 1}`);
            remove.onclick = () => {
                change(key, (current) => current.filter((_, index) => index !== i));
                redraw(
                    values.length === 1 ? `add-${key}` : `${key}.${Math.min(i, values.length - 2)}`,
                );
            };
        }
        const add = el('button', group, `Add ${title.toLowerCase()}`);
        add.id = `draft-${item.id}-add-${key}`;
        add.onclick = () => {
            change(key, (current) => [...current, '']);
            redraw(`${key}.${values.length}`);
        };
    }

    function endpoint(title, key) {
        const group = el('fieldset', form);
        el('legend', group, title);
        const control = text(group, `${title} label`, `${key}.label`, item[key].label);
        if (labels.length) {
            const picker = el('select', group);
            picker.setAttribute('aria-label', `Choose an existing ${title.toLowerCase()} label`);
            el('option', picker, 'Choose a defined label').value = '';
            for (const label of labels) el('option', picker, label).value = label;
            picker.onchange = () => {
                if (picker.value) {
                    control.value = picker.value;
                    change(`${key}.label`, picker.value);
                }
                picker.value = '';
            };
        }
        el('p', group, 'Type another label to create a referenced-only endpoint.', 'muted');
        list(group, `${title} ID column`, `${key}.id_column`, item[key].id_column);
    }

    if (item.kind === 'mapping') {
        text(form, 'Target schema (optional)', 'target_schema', item.target_schema);
        const filename = text(form, 'Output filename', 'filename', item.filename);
        filename.placeholder = 'mapping.yaml';
        el('p', form, 'The filename is used for download and Explore provenance.', 'muted');
    } else if (item.kind === 'table') {
        text(form, 'Table name', 'name', item.name);
        list(form, 'Primary key column', 'primary_keys', item.primary_keys);
        const sql = field(form, 'Source SQL', 'sql', 'textarea', item.sql ?? '');
        const include = el('label', form, null, 'builder-check');
        const checkbox = el('input', include);
        checkbox.type = 'checkbox';
        checkbox.checked = item.sql !== null;
        include.append(' Include source SQL');
        sql.disabled = !checkbox.checked;
        checkbox.onchange = () => {
            sql.disabled = !checkbox.checked;
            change('sql', checkbox.checked ? sql.value : null);
        };
        sql.oninput = () => change('sql', sql.value);
        const refresh = field(form, 'Refresh source', 'refresh_source', 'select');
        for (const [value, title] of REFRESH_OPTIONS) el('option', refresh, title).value = value;
        refresh.value = item.refresh_source === null ? 'omit' : String(item.refresh_source);
        refresh.onchange = () =>
            change('refresh_source', refresh.value === 'omit' ? null : refresh.value === 'true');
    } else if (item.kind === 'sink') {
        text(form, 'Sink name', 'name', item.name);
        el('p', form, 'The same sink name across tables shares entity labels.', 'muted');
    } else {
        if (item.kind === 'vertex') {
            const button = field(form, 'Vertex label', 'label', 'button');
            button.onclick = rename;
            updateVertexButton(button, item);
            list(form, 'ID column', 'id_column', item.id_column);
        } else {
            text(form, 'Edge label', 'label', item.label);
            endpoint('From', 'from');
            endpoint('To', 'to');
        }
        list(form, 'Property', 'properties', item.properties);
    }

    return (current, issues) => {
        if (current.kind === 'vertex') updateVertexButton(controls.get('label').control, current);
        const byField = Map.groupBy(issues, ({ field }) => field);
        for (const [key, { control, feedback }] of controls) {
            const fieldIssues = byField.get(key) ?? [];
            control.setAttribute(
                'aria-invalid',
                String(fieldIssues.some(({ severity }) => severity !== 'warning')),
            );
            feedback.textContent = fieldIssues.map(({ message }) => message).join(' ');
            feedback.hidden = !fieldIssues.length;
        }
    };
}

function updateVertexButton(button, item) {
    button.textContent = item.label ? `Rename “${item.label}”` : 'Set vertex label';
}
