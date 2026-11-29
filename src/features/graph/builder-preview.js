import * as d3 from 'd3';
import { $, el } from '../../shared/dom.js';
import { layoutGraph } from './layout.js';
import { addGraphMarkers, createGraphRenderer } from './renderer.js';

export function createBuilderGraphPreview() {
    const canvas = $('builder-canvas');
    const sink = $('builder-preview-sink');
    const mode = $('builder-preview-layout');
    const fitButton = $('builder-preview-fit');
    const message = $('builder-graph-message');
    const svg = d3.select('#builder-diagram');
    const arrows = addGraphMarkers(svg, 'builder-');
    const viewport = svg.append('g');
    const zoom = d3
        .zoom()
        .scaleExtent([0.05, 4])
        .clickDistance(4)
        .on('zoom', (event) => {
            viewport.attr('transform', event.transform);
        });
    const state = { graph: null, layout: null, selected: null, dragged: new Set() };
    let graphs = new Map();
    let pendingKey = null;
    let renderedKey = null;
    let generation = 0;
    let visible = false;

    const reportStatus = (text) => {
        message.textContent = text;
    };
    const panMode = () => false;
    function select(selection) {
        state.selected = selection;
        renderer.highlight();
    }
    const renderer = createGraphRenderer({
        state,
        svg,
        viewport,
        zoom,
        panMode,
        select,
        canvas,
        arrows,
        reportStatus,
    });
    svg.call(zoom).on('click', () => select(null));

    // Only data visible on the canvas can invalidate its geometry and interaction state.
    function layoutKey(graph) {
        return JSON.stringify([
            graph.sink,
            mode.value,
            graph.nodes.map((node) => [
                node.id,
                [...new Set(node.definitions.map((entry) => entry.table))],
            ]),
            graph.edges.map(({ id, label, source, target }) => [id, label, source, target]),
        ]);
    }

    async function arrange() {
        const graph = graphs.get(sink.value);
        if (!visible || !graph) return;
        const key = layoutKey(graph);
        if (key === pendingKey) return;
        if (key === renderedKey) {
            if (pendingKey !== null) {
                ++generation;
                pendingKey = null;
                renderer.startLive();
            }
            reportStatus('');
            state.graph = graph;
            fitButton.disabled = false;
            return;
        }

        const request = ++generation;
        pendingKey = key;
        renderer.stopLive();
        fitButton.disabled = true;
        reportStatus('Calculating graph layout…');
        try {
            const layout = await layoutGraph(graph, { mode: mode.value });
            if (request !== generation) return;
            const current = graphs.get(sink.value);
            state.graph = current;
            state.layout = layout;
            const selection = state.selected;
            if (
                selection &&
                !current[selection.kind === 'node' ? 'nodes' : 'edges'].some(
                    ({ id }) => id === selection.id,
                )
            ) {
                state.selected = null;
            }
            state.dragged.clear();
            renderer.render();
            renderer.startLive();
            renderer.fit();
            renderedKey = key;
            fitButton.disabled = false;
            reportStatus('');
        } catch (error) {
            if (request !== generation) return;
            reportStatus(
                `Graph layout failed: ${error.message}${renderedKey ? ' The canvas shows the previous layout.' : ''}`,
            );
        } finally {
            if (request === generation) pendingKey = null;
        }
    }

    sink.onchange = mode.onchange = arrange;
    fitButton.onclick = renderer.fit;
    function setGraphs(next) {
        graphs = next;
        const previous = sink.value;
        const names = [...graphs.keys()];
        if (
            names.length !== sink.options.length ||
            names.some((name, index) => name !== sink.options[index].value)
        ) {
            sink.replaceChildren();
            for (const name of names) el('option', sink, name).value = name;
        }
        sink.value = graphs.has(previous)
            ? previous
            : graphs.has('neptune')
              ? 'neptune'
              : (names[0] ?? '');
        sink.disabled = names.length <= 1;
        mode.disabled = names.length === 0;
        canvas.hidden = names.length === 0;
        arrange();
    }
    return {
        setGraphs,
        setVisible(next) {
            if (visible === next) return;
            visible = next;
            if (visible) {
                if (
                    renderedKey &&
                    graphs.has(sink.value) &&
                    renderedKey === layoutKey(graphs.get(sink.value))
                ) {
                    renderer.resume();
                }
                arrange();
            } else {
                ++generation;
                pendingKey = null;
                renderer.pause();
                svg.interrupt();
            }
        },
        reset() {
            ++generation;
            pendingKey = renderedKey = null;
            renderer.stopLive();
            renderer.clearGraph();
            svg.interrupt();
            state.graph = state.layout = state.selected = null;
            state.dragged.clear();
            fitButton.disabled = true;
            reportStatus('No graph to preview yet.');
            setGraphs(new Map());
        },
    };
}
