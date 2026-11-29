import { $, el } from '../../shared/dom.js';

export function createDraftDialog() {
    const dialog = $('builder-dialog');
    const title = $('builder-dialog-title');
    const content = $('builder-dialog-content');
    const actions = $('builder-dialog-actions');
    return (heading, render) => {
        title.textContent = heading;
        content.replaceChildren();
        actions.replaceChildren();
        const cancel = el('button', actions, 'Cancel');
        cancel.autofocus = true;
        cancel.onclick = () => dialog.close();
        function action(label, callback) {
            const button = el('button', actions, label);
            button.onclick = () => {
                if (callback()) dialog.close();
            };
            return button;
        }
        render(content, action);
        dialog.showModal();
        return dialog;
    };
}
