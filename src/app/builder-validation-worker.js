import { prepareGeneratedYaml } from '../features/authoring/generated-yaml.js';
import { parse, prepareDocuments } from '../features/import/yaml-import.js';
import { BUNDLE_FORMAT } from '../domain/mapping-bundle.js';

function preview({ mapping, filename, validate }) {
    const generated = prepareGeneratedYaml(mapping, filename);
    if (validate) {
        try {
            prepareDocuments([{ filename, config: parse(generated.text) }]);
        } catch (error) {
            return { ...generated, error: error.message };
        }
    }
    return generated;
}

self.onmessage = ({ data }) => {
    const { mapping, filename } = data;
    try {
        if (data.mode === 'preview') {
            const result = {};
            for (const [key, job] of Object.entries(data.documents)) {
                try {
                    result[key] = preview(job);
                } catch (error) {
                    result[key] = { error: error.message };
                }
            }
            self.postMessage({ result });
            return;
        }
        if (data.mode === 'source') {
            const config = parse(data.text);
            if (data.bundle !== (config?.ontology_bundle === BUNDLE_FORMAT)) {
                throw new Error(
                    data.bundle
                        ? 'Keep the Super YAML bundle format when editing this document.'
                        : 'Edit this document as a source mapping.',
                );
            }
            const documents = data.documents.map((doc) => (doc.config ? doc : { ...doc, config }));
            self.postMessage({ result: prepareDocuments(documents) });
            return;
        }
        const generated = prepareGeneratedYaml(mapping, filename);
        const parsed = parse(generated.text);
        const result = prepareDocuments([{ config: parsed, filename: generated.filename }]);
        self.postMessage({ result: { ...generated, ...result } });
    } catch (error) {
        const message =
            error instanceof RangeError
                ? 'The YAML serializer could not process a long value. Shorten large fields such as source SQL.'
                : error.message;
        self.postMessage({ error: message });
    }
};
