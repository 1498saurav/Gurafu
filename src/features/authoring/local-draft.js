import { LIMITS, validateMappingData } from '../../domain/import-limits.js';
import { designSinks, projectDesign } from '../../domain/design-model.js';

const STORAGE_KEY = 'gurafu.visual-designer.v1';
const MAX_DRAFT_LENGTH = Math.min(LIMITS.fileBytes, 4 * 1024 * 1024);

export function hasLocalDraft() {
    return localStorage.getItem(STORAGE_KEY) !== null;
}

export function saveLocalDraft(draft) {
    const data = JSON.stringify(draft);
    if (data.length > MAX_DRAFT_LENGTH)
        throw new Error('This workspace exceeds the browser draft size limit.');
    validateMappingData(JSON.parse(data));
    localStorage.setItem(STORAGE_KEY, data);
}

export function readLocalDraft() {
    const text = localStorage.getItem(STORAGE_KEY);
    if (!text) throw new Error('No saved draft was found.');
    if (text.length > MAX_DRAFT_LENGTH) throw new Error('Saved draft exceeds the workspace limit.');
    const draft = validateMappingData(JSON.parse(text));
    if (!draft?.model) throw new Error('Saved draft has an unsupported workspace format.');
    for (const model of [draft.model, draft.original].filter(Boolean)) {
        if (
            !model.sources?.length ||
            model.sources.length > LIMITS.files ||
            !Array.isArray(model.tables) ||
            model.tables.length > LIMITS.tables ||
            !Array.isArray(model.identities) ||
            model.scratch?.id !== 'unmapped'
        ) {
            throw new Error('Saved draft has an unsupported workspace format.');
        }
        for (const sink of designSinks(model)) {
            const { graph } = projectDesign(model, sink);
            const ids = [...graph.nodes, ...graph.edges].map(({ id }) => id);
            if (
                ids.some((id) => typeof id !== 'string' || !id) ||
                new Set(ids).size !== ids.length
            ) {
                throw new Error('Saved draft has invalid graph identifiers.');
            }
        }
    }
    return draft;
}

export function forgetLocalDraft() {
    localStorage.removeItem(STORAGE_KEY);
}
