import { CORE_SCHEMA, dump } from 'js-yaml';
import { LIMITS, validateMappingData } from '../../domain/import-limits.js';

function mappingFilename(value) {
    const stem = value
        .trim()
        .replace(/\.ya?ml$/i, '')
        .replace(/[^\p{L}\p{N}\p{M}_-]+/gu, '-')
        .replace(/^-+|-+$/g, '');
    return `${[...stem].slice(0, 56).join('') || 'mapping'}.yaml`;
}

export function prepareGeneratedYaml(mapping, requestedFilename) {
    // Bound the input before emitting YAML. The importer enforces the exact UTF-8 byte limit.
    validateMappingData(mapping, LIMITS.fileBytes);
    const text = dump(mapping, { schema: CORE_SCHEMA, lineWidth: 100, noRefs: true });
    const filename = mappingFilename(requestedFilename);
    return { text, filename };
}
