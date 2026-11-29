import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import process from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';

const chrome =
    process.env.CHROME_BIN ??
    (process.platform === 'darwin'
        ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
        : 'chromium');
const temp = await mkdtemp(join(tmpdir(), 'gurafu-browser-'));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer(async (request, response) => {
    const path = request.url;
    if (path !== '/gurafu/' && !/^\/gurafu\/assets\/[\w.-]+$/.test(path)) {
        response.writeHead(404).end();
        return;
    }
    try {
        const file = path === '/gurafu/' ? 'index.html' : path.slice('/gurafu/'.length);
        const data = await readFile(join('dist', file));
        response.writeHead(200, { 'Content-Type': types[extname(file)] }).end(data);
    } catch {
        response.writeHead(404).end();
    }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const child = spawn(
    chrome,
    [
        '--headless',
        '--remote-debugging-pipe',
        '--disable-background-networking',
        '--no-first-run',
        '--no-default-browser-check',
        `--user-data-dir=${temp}`,
        'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
);
const close = once(child, 'close');
const commands = new Map();
const exceptions = [];
const networkRequests = [];
let sessionId;
let requestId = 0;
let buffer = '';
child.stdio[4].setEncoding('utf8');
child.stdio[4].on('data', (chunk) => {
    buffer += chunk;
    const records = buffer.split('\0');
    buffer = records.pop();
    for (const record of records) {
        const message = JSON.parse(record);
        if (message.method === 'Runtime.exceptionThrown') {
            exceptions.push(message.params.exceptionDetails.exception?.description);
        }
        if (message.method === 'Network.requestWillBeSent') {
            networkRequests.push(message.params.request.url);
        }
        const command = commands.get(message.id);
        if (command) {
            commands.delete(message.id);
            if (message.error) command.reject(new Error(message.error.message));
            else command.resolve(message.result);
        }
    }
});

async function cdp(method, params = {}, useSession = true) {
    const id = ++requestId;
    const task = new Promise((resolve, reject) => commands.set(id, { resolve, reject }));
    child.stdio[3].write(
        JSON.stringify({ id, method, params, sessionId: useSession ? sessionId : undefined }) +
            '\0',
    );
    const timeout = new globalThis.AbortController();
    try {
        return await Promise.race([
            task,
            close.then(() => {
                throw new Error('Chromium exited during ' + method);
            }),
            delay(8000, null, { signal: timeout.signal }).then(() => {
                throw new Error('CDP timed out during ' + method);
            }),
        ]);
    } finally {
        commands.delete(id);
        timeout.abort();
    }
}
async function evaluate(expression) {
    const { result, exceptionDetails } = await cdp('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
    });
    if (exceptionDetails)
        throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
}
async function until(expression, description) {
    for (let i = 0; i < 100; i++) {
        if (await evaluate(expression)) return;
        await delay(80);
    }
    assert.fail(`${description}. Browser errors: ${exceptions.join(' | ')}`);
}
const click = (selector) =>
    evaluate(
        `document.querySelector(${JSON.stringify(selector)}).dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
    );
const button = (label, scope = 'body') =>
    evaluate(`
    (() => {
        const control = [...document.querySelectorAll(${JSON.stringify(scope + ' button')})]
            .find((element) => element.textContent === ${JSON.stringify(label)} && element.checkVisibility());
        if (!control || control.disabled) throw new Error('Missing or disabled button');
        control.click();
    })()`);
const fill = (label, value, event = 'input') =>
    evaluate(`
    (() => {
        const scope = document.querySelector('dialog[open]') ?? document;
        const control = [...scope.querySelectorAll('label')].find((el) =>
            el.textContent.trim() === ${JSON.stringify(label)} && el.checkVisibility())?.control;
        if (!control) throw new Error('Missing form control');
        control.value = ${JSON.stringify(value)};
        control.dispatchEvent(new Event(${JSON.stringify(event)}, { bubbles: true }));
    })()`);
const all = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})]`;
const count = (selector) => evaluate(`${all(selector)}.length`);
const text = (selector) =>
    evaluate(`document.querySelector(${JSON.stringify(selector)}).textContent`);
const entity = (label) => `#graph [data-node][aria-label="${label}"]`;
const edge = (label) => `#graph path[data-edge][aria-label^="${label}:"]`;
const elementPoint = (selector) =>
    evaluate(`(() => {
    const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
})()`);
async function mouse(type, position, options = {}) {
    await cdp('Input.dispatchMouseEvent', { type, ...position, ...options });
}
async function drag(from, to) {
    await mouse('mouseMoved', from);
    await mouse('mousePressed', from, { button: 'left', buttons: 1, clickCount: 1 });
    await mouse('mouseMoved', { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, { buttons: 1 });
    await mouse('mouseMoved', to, { buttons: 1 });
    await mouse('mouseReleased', to, { button: 'left', clickCount: 1 });
}
async function key(key, code, windowsVirtualKeyCode, modifiers = 0) {
    for (const type of ['keyDown', 'keyUp']) {
        await cdp('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
    }
}
async function form(selector) {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).requestSubmit()`);
}
async function open(selector) {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).open = true`);
}
async function assignMapping() {
    await evaluate(
        `document.querySelector('#details [data-mapping-fields] select').selectedIndex = 1`,
    );
    await form('#details [data-mapping-fields] form');
}
async function importFile(selector, path) {
    const { root } = await cdp('DOM.getDocument');
    const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector });
    await cdp('DOM.setFileInputFiles', { nodeId, files: [path] });
}
async function downloaded(name) {
    for (let i = 0; i < 50 && !(await readdir(temp)).includes(name); i++) await delay(100);
    return readFile(join(temp, name), 'utf8');
}
const ready = () =>
    until('!document.querySelector("#yaml-download").disabled', 'YAML did not validate');

try {
    const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' }, false);
    ({ sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true }, false));
    await cdp('Runtime.enable');
    await cdp('Network.enable');
    await cdp('Emulation.setDeviceMetricsOverride', {
        width: 1365,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
    });
    await cdp(
        'Browser.grantPermissions',
        { origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] },
        false,
    );
    await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: temp }, false);
    await cdp('Page.navigate', { url: origin + '/gurafu/' });
    await until(
        'document.readyState === "complete" && !!document.querySelector("#design-mode").onclick',
        'App did not initialize',
    );
    await cdp('DOM.enable');
    assert.equal(await count('#workspace'), 1);
    assert.equal(await evaluate('localStorage.length'), 0);
    await click('#create-first');
    await fill('Entity name', 'Account');
    await form('#canvas-editor form');
    assert.equal(await count(entity('Account')), 1);
    assert.equal(
        await evaluate('document.querySelector("#design-mode").getAttribute("aria-pressed")'),
        'true',
    );
    assert.equal(await count(entity('Account') + ' .connection-handle'), 4);
    const first = await elementPoint(entity('Account') + ' [data-direction="right"]');
    await drag(first, { x: first.x + 145, y: first.y + 88 });
    await fill('Entity name', 'Invoice');
    await fill('Relationship name', 'owns');
    await form('#canvas-editor form');
    assert.equal(await count(edge('owns')), 1);
    assert.match(await text('#details'), /Invoice/);
    await click(entity('Account'));
    const accountId = await evaluate(`document.querySelector('${entity('Account')}').dataset.node`);
    let point = await elementPoint(entity('Account') + ' [data-direction="bottom"]');
    await drag(point, await elementPoint(entity('Invoice')));
    await fill('Relationship name', 'pays');
    await form('#canvas-editor form');
    assert.equal(await count('#graph .edge'), 2);
    assert.equal(await count('#graph .edge-endpoint'), 2);
    const edgeId = await evaluate(`document.querySelector('${edge('pays')}').dataset.edge`);
    await button('Reverse direction', '#canvas-actions');
    assert.equal(await count('#graph [aria-label="pays: Invoice to Account"]'), 1);
    point = await elementPoint('#graph [data-endpoint="target"]');
    await drag(point, await elementPoint(entity('Invoice')));
    assert.equal(await count('#graph [aria-label="pays: Invoice to Invoice"]'), 1);
    await button('Edit relationship', '#canvas-actions');
    await fill('Relationship name', 'pays again');
    await form('#canvas-editor form');
    assert.equal(
        await evaluate(`document.querySelector('${edge('pays again')}').dataset.edge`),
        edgeId,
    );
    await button('Delete relationship', '#canvas-actions');
    await button('Delete', '#design-dialog');
    assert.equal(await count('#graph .edge'), 1);
    await key('z', 'KeyZ', 90, 2);
    assert.equal(await count('#graph .edge'), 2);
    await key('Z', 'KeyZ', 90, 10);
    assert.equal(await count('#graph .edge'), 1);

    await click(entity('Account'));
    const before = await evaluate(`(() => {
        const node = document.querySelector('${entity('Account')}');
        window.selectedNode = node;
        return [node.getAttribute('transform'), document.querySelector('#graph > g').getAttribute('transform'), node.getBoundingClientRect().top];
    })()`);
    await click('#explore-mode');
    assert.equal(await evaluate('selectedNode.classList.contains("selected")'), true);
    await click('#design-mode');
    assert.deepEqual(
        await evaluate(
            `[selectedNode.getAttribute('transform'), document.querySelector('#graph > g').getAttribute('transform'), selectedNode.getBoundingClientRect().top]`,
        ),
        before,
    );
    await button('Edit entity', '#canvas-actions');
    await fill('Entity name', 'Account 雪');
    await form('#canvas-editor form');
    assert.equal(
        await evaluate(`document.querySelector('${entity('Account 雪')}').dataset.node`),
        accountId,
    );
    assert.equal(await count('#graph [aria-label="owns: Account 雪 to Invoice"]'), 1);

    await click('#yaml-toggle');
    await until(
        'document.querySelector("#yaml-preview").textContent.includes("owns")',
        'Draft YAML did not render',
    );
    assert.equal(await evaluate('document.querySelector("#yaml-download").disabled'), true);
    await click('#validation-toggle');
    assert.match(await text('#validation-panel'), /source table/);
    await button('Account 雪 needs vertex ID columns.', '#validation-panel');
    assert.equal(
        await evaluate('document.querySelector("#details [data-mapping-fields]").open'),
        true,
    );
    await click('#validation-toggle');
    await open('#details details:has(> summary + details)');
    await evaluate(
        `[...document.querySelectorAll('#details summary')].find(n => n.textContent === 'New source table').parentElement.open = true`,
    );
    await fill('Source table name', 'synthetic_records');
    await fill('Primary keys (one per line)', '0\nfalse');
    await fill('Source SQL', 'SELECT 1\nFROM synthetic');
    await evaluate(
        `[...document.querySelectorAll('#details select')].find(n => n.parentNode.firstChild.textContent === 'Refresh source').value = 'false'`,
    );
    await button('Add source table', '#details');
    await open('#details [data-mapping-fields]');
    await fill('Vertex ID columns (one per line)', '0\nfalse');
    await fill('Properties (one per line)', 'null\namount:total');
    await assignMapping();
    await click(entity('Invoice'));
    await open('#details [data-mapping-fields]');
    await fill('Vertex ID columns (one per line)', 'invoice_id');
    await assignMapping();
    await click(edge('owns'));
    await open('#details [data-mapping-fields]');
    await fill('Source ID columns (one per line)', '0\nfalse');
    await fill('Target ID columns (one per line)', 'invoice_id');
    await assignMapping();
    await ready();
    const yaml = await text('#yaml-preview');
    assert.match(yaml, /refresh_source: false/);
    assert.match(yaml, /FROM synthetic/);
    assert.match(yaml, /Account 雪/);
    assert.ok(await count('#yaml-preview .yaml-key'));
    await click('#yaml-copy');
    await until(
        'document.querySelector("#yaml-status").textContent === "YAML copied."',
        'Copy failed',
    );
    assert.equal(await evaluate('navigator.clipboard.readText()'), yaml);
    await click('#yaml-download');
    assert.equal(await downloaded('mapping.yaml'), yaml);
    assert.equal(await text('#dirty'), '');

    await importFile('#file', join(temp, 'mapping.yaml'));
    await until(
        'document.querySelector("#status").textContent === "Layout ready"',
        'Exported mapping did not import',
    );
    assert.equal(await count('#graph [aria-label="owns: Account 雪 to Invoice"]'), 1);
    for (const layout of ['LIVE', 'RIGHT', 'DOWN', 'ENTERPRISE']) {
        await evaluate(`(() => {
            const select = document.querySelector('#mode');
            select.value = '${layout}';
            select.dispatchEvent(new Event('change'));
        })()`);
        await until(
            'document.querySelector("#status").textContent === "Layout ready"',
            `Layout ${layout} did not render`,
        );
    }
    await ready();
    await click('#yaml-edit');
    const setSource = (value) =>
        evaluate(`document.querySelector('#yaml-input').value = ${JSON.stringify(value)}`);
    await setSource('tables: [');
    await click('#yaml-apply');
    await until(
        'document.querySelector("#yaml-status").textContent.includes("unexpected end")',
        'Malformed source YAML was applied',
    );
    assert.equal(await count(entity('Invoice')), 1);
    await setSource(yaml.replaceAll('Invoice', 'Statement'));
    await click('#yaml-apply');
    await until(
        `!!document.querySelector('${entity('Statement')}')`,
        'Valid source YAML did not apply',
    );
    await click('#yaml-compare');
    await until(
        'document.querySelector("#yaml-original").textContent.includes("Invoice")',
        'Original mapping preview missing',
    );
    await ready();
    await click('#yamlExport');
    assert.match(await downloaded('super-ontology.yaml'), /ontology-super-yaml\/v1/);

    const other = join(temp, 'secondary.yaml');
    await writeFile(
        other,
        `target_schema: second
catalog: retained
tables:
  - name: secondary
    custom: 0
    sinks:
      another_sink:
        vertex:
          - label: Separate
            id_column: [id]
`,
    );
    await importFile('#appendFile', other);
    await until(
        'document.querySelector("#schema").textContent.includes("2 source file")',
        'Second source was lost',
    );
    await click(entity('Account 雪'));
    await button('Delete entity', '#canvas-actions');
    assert.match(await text('#design-dialog-content'), /owns.*will also be deleted/);
    await button('Cancel', '#design-dialog');
    assert.equal(await count(edge('owns')), 1);
    await click('#workspace-options');
    await evaluate('document.querySelector("#persist-draft").click()');
    await until(
        'document.querySelector("#draft-status").textContent.includes("saved in this browser")',
        'Opt-in save failed',
    );
    await cdp('Page.reload');
    await until(
        '!!document.querySelector("#design-mode").onclick',
        'App did not initialize after reload',
    );
    assert.equal(await count('#graph .node'), 0);
    await click('#design-mode');
    await click('#workspace-options');
    await click('#restore-draft');
    await until(
        `!!document.querySelector('${entity('Statement')}')`,
        'Saved graph was not restored',
    );
    assert.equal(await count(edge('owns')), 1);
    assert.match(await text('#schema'), /2 source file/);
    await click('#forget-draft');
    await button('Delete saved draft', '#design-dialog');
    assert.equal(await evaluate('localStorage.length'), 0);
    await click('#reset-graph');
    await button('Reset graph', '#design-dialog');
    assert.equal(await count('#graph .node'), 0);
    await click('#undo');
    assert.equal(await count('#graph .node'), 2);

    await click('#fit');
    await delay(330);
    assert.equal(
        await evaluate(`(() => {
        const canvas = document.querySelector('#canvas').getBoundingClientRect();
        return [...document.querySelectorAll('.node-box')].every(node => {
            const box = node.getBoundingClientRect();
            return box.left >= canvas.left && box.right <= canvas.right && box.top >= canvas.top && box.bottom <= canvas.bottom;
        });
    })()`),
        true,
    );
    const blank = await evaluate(`(() => {
        const rect = document.querySelector('#graph').getBoundingClientRect();
        return { x: rect.left + 36, y: rect.bottom - 70 };
    })()`);
    await mouse('mousePressed', blank, { button: 'right', buttons: 2, clickCount: 1 });
    await mouse('mouseReleased', blank, { button: 'right', clickCount: 1 });
    await button('+ Create entity', '#canvas-editor');
    await fill('Entity name', '<script> Δ');
    await form('#canvas-editor form');
    assert.equal(await count(entity('<script> Δ')), 1);
    assert.equal(await count('#graph script'), 0);
    await click('#undo');
    for (const clickCount of [1, 2]) {
        await mouse('mousePressed', blank, { button: 'left', buttons: 1, clickCount });
        await mouse('mouseReleased', blank, { button: 'left', clickCount });
    }
    await fill('Entity name', 'Double click');
    await form('#canvas-editor form');
    assert.equal(await count(entity('Double click')), 1);
    await click('#undo');

    await click('#export');
    const json = JSON.parse(await downloaded('ontology-graph.json'));
    assert.equal(
        json.nodes.some((node) => node.id === 'Account 雪'),
        true,
    );
    await click('#svgExport');
    const svg = await downloaded('ontology.svg');
    assert.match(svg, /Account 雪/);
    assert.doesNotMatch(svg, /graph-edit-control|data-graph-handle|<script/);

    await cdp('Emulation.setDeviceMetricsOverride', {
        width: 390,
        height: 800,
        deviceScaleFactor: 1,
        mobile: false,
    });
    assert.equal(
        await evaluate('getComputedStyle(document.querySelector("#workspace")).flexDirection'),
        'column',
    );
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    assert.deepEqual(exceptions, []);
    assert.deepEqual(
        networkRequests.filter((url) => !url.startsWith(origin + '/') && !url.startsWith('blob:')),
        [],
    );
    process.stdout.write('Visual Designer and Explore browser checks passed at /gurafu/.\n');
} finally {
    child.kill();
    await close.catch(() => {});
    server.closeAllConnections();
    server.close();
    await rm(temp, { recursive: true, force: true });
}
