const PREPARATION_TIMEOUT = 5000;

// Stop superseded serialization and parsing instead of letting large drafts queue behind them.
export function validateBuilderMapping(mapping, filename, signal) {
    return prepareYaml({ mapping, filename }, signal);
}

export function validateDesignYaml(job, signal) {
    return prepareYaml(job, signal);
}

function prepareYaml(job, signal) {
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const worker = new Worker(new URL('./builder-validation-worker.js', import.meta.url), {
            type: 'module',
        });
        function cleanup() {
            clearTimeout(timeout);
            signal.removeEventListener('abort', abort);
            worker.terminate();
        }
        function abort() {
            cleanup();
            reject(signal.reason);
        }
        const timeout = setTimeout(() => {
            cleanup();
            reject(
                new Error(
                    'YAML validation took too long. Reduce large text fields or split the mapping.',
                ),
            );
        }, PREPARATION_TIMEOUT);
        signal.addEventListener('abort', abort, { once: true });
        worker.onmessage = ({ data }) => {
            cleanup();
            if (data.error) reject(new Error(data.error));
            else resolve(data.result);
        };
        worker.onerror = (event) => {
            event.preventDefault();
            cleanup();
            reject(
                new Error(
                    'The YAML validation worker could not start. Reload the workspace and try again.',
                ),
            );
        };
        try {
            worker.postMessage(job);
        } catch (error) {
            cleanup();
            reject(error);
        }
    });
}
