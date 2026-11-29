import * as d3 from 'd3';
import { neighborhood } from '../../domain/graph-model.js';
import { createCardSimulation } from './layout.js';
import { placeEdgeLabels } from './edge-labels.js';
import { curve } from './edge-routing.js';
// Rendering owns SVG selections and live simulation; application owns imported mappings.
export function addGraphMarkers(svg, prefix) {
    const defs = svg.append('defs');
    const arrows = { normal: `${prefix}arrow`, active: `${prefix}arrowActive` };
    for (const [id, color] of [
        [arrows.normal, '#8799ad'],
        [arrows.active, '#2358b9'],
    ]) {
        defs.append('marker')
            .attr('id', id)
            .attr('viewBox', '0 0 10 10')
            .attr('refX', 9)
            .attr('refY', 5)
            .attr('markerWidth', 7)
            .attr('markerHeight', 7)
            .attr('orient', 'auto')
            .append('path')
            .attr('d', 'M0 0 L10 5 L0 10 Z')
            .attr('fill', color);
    }
    return arrows;
}

export function createGraphRenderer({
    state,
    svg,
    viewport,
    zoom,
    panMode,
    select,
    canvas,
    search,
    labels,
    arrows,
    reportStatus,
    onMove = () => {},
}) {
    let nodesSel, edgesSel, hitSel, labelsSel, endpointLayer;
    const live = () => state.layout?.mode === 'LIVE';
    const enterprise = () => state.layout?.mode === 'ENTERPRISE' || live();
    let liveSimulation = null;
    function stopLive() {
        if (liveSimulation) {
            liveSimulation.stop();
            liveSimulation = null;
        }
    }
    let edgeLabelPlacements = new Map();
    const measurementContext = document.createElement('canvas').getContext('2d');
    measurementContext.font = '11px system-ui';
    function render() {
        viewport.selectAll('*').remove();
        const { nodes, edges } = state.layout;
        edgesSel = viewport
            .append('g')
            .selectAll('path')
            .data(edges, (d) => d.id)
            .join('path')
            .attr('class', (edge) => (edge.incomplete ? 'edge incomplete' : 'edge'))
            .attr('marker-end', `url(#${arrows.normal})`);
        hitSel = viewport
            .append('g')
            .selectAll('path')
            .data(edges, (d) => d.id)
            .join('path')
            .attr('class', 'edge-hit')
            .attr('data-edge', (e) => e.id)
            .attr('tabindex', 0)
            .attr('role', 'button')
            .attr(
                'aria-label',
                (e) => `${e.label}: ${e.sourceLabel ?? e.source} to ${e.targetLabel ?? e.target}`,
            )
            .on('keydown', (ev, e) => {
                if (ev.key !== 'Enter' && ev.key !== ' ') return;
                ev.preventDefault();
                select({ kind: 'edge', id: e.id });
            })
            .on('click', (ev, e) => {
                if (panMode()) return;
                ev.stopPropagation();
                select({
                    kind: 'edge',
                    id: e.id,
                });
            });
        labelsSel = viewport
            .append('g')
            .selectAll('text')
            .data(edges, (d) => d.id)
            .join('text')
            .attr('class', 'edge-label')
            .attr('data-edge', (e) => e.id)
            .attr('text-anchor', 'middle')
            .attr('dominant-baseline', 'middle')
            .text((d) => d.label)
            .on('click', (ev, e) => {
                if (panMode()) return;
                ev.stopPropagation();
                select({
                    kind: 'edge',
                    id: e.id,
                });
            });
        nodesSel = viewport
            .append('g')
            .selectAll('g')
            .data(nodes, (d) => d.id)
            .join('g')
            .attr(
                'class',
                (d) =>
                    `node${d.definitions.length ? '' : ' undefined'}${enterprise() ? ' enterprise-node' : ''}${d.incomplete ? ' incomplete' : ''}`,
            )
            .attr('tabindex', 0)
            .attr('role', 'button')
            .attr('data-node', (d) => d.id)
            .attr('aria-label', (d) => d.label ?? d.id)
            .on('keydown', (ev, n) => {
                if (ev.target === ev.currentTarget && (ev.key === 'Enter' || ev.key === ' ')) {
                    ev.preventDefault();
                    select({
                        kind: 'node',
                        id: n.id,
                    });
                }
            })
            .on('click', (ev, n) => {
                if (panMode()) return;
                ev.stopPropagation();
                select({
                    kind: 'node',
                    id: n.id,
                });
            })
            .call(
                d3
                    .drag()
                    .filter(
                        (ev) =>
                            !panMode() &&
                            !ev.ctrlKey &&
                            !ev.button &&
                            !ev.target.closest('[data-graph-handle]'),
                    )
                    .clickDistance(4)
                    .container(() => viewport.node())
                    .subject((ev, n) => n)
                    .on('start', () => {
                        svg.interrupt();
                        canvas.classList.add('moving-node');
                    })
                    .on('drag', (ev, n) => {
                        n.x = ev.x;
                        n.y = ev.y;
                        state.dragged.add(n.id);
                        if (live() && liveSimulation) {
                            n.fx = ev.x;
                            n.fy = ev.y;
                            n.vx = 0;
                            n.vy = 0;
                            liveSimulation.alphaTarget(0.22).restart();
                        }
                        drawPositions();
                        highlight();
                    })
                    .on('end', (ev, n) => {
                        if (state.dragged.has(n.id)) onMove(n);
                        canvas.classList.remove('moving-node');
                        if (live() && liveSimulation && !ev.active) {
                            liveSimulation.alphaTarget(0);
                        }
                        reportStatus(
                            live()
                                ? 'Node pinned · Connected graph settles · Auto layout to reset'
                                : 'Manual positions retained · Auto layout to reset',
                        );
                    }),
            );
        {
            nodesSel
                .append('rect')
                .attr('class', 'node-box')
                .attr('x', (n) => -n.width / 2)
                .attr('y', (n) => -n.height / 2)
                .attr('width', (n) => n.width)
                .attr('height', (n) => n.height)
                .attr('rx', live() ? 14 : enterprise() ? 15 : 7);
            nodesSel
                .append('text')
                .attr('class', 'node-name')
                .attr('text-anchor', 'middle')
                .attr('y', live() ? -2 : -3)
                .text((n) => n.label ?? n.id);
            nodesSel
                .append('text')
                .attr('class', 'node-meta')
                .attr('text-anchor', 'middle')
                .attr('y', live() ? 12 : 14)
                .text((n) =>
                    enterprise()
                        ? n.subtitle
                        : n.incomplete
                          ? 'Incomplete mapping'
                          : n.definitions.length
                            ? `${n.references.length} relationship${n.references.length === 1 ? '' : 's'}`
                            : 'Referenced only',
                );
        }
        nodesSel
            .append('title')
            .text((n) =>
                enterprise()
                    ? [n.label ?? n.id, ...new Set(n.definitions.map((d) => d.table))].join('\n')
                    : (n.label ?? n.id),
            );
        const handles = nodesSel
            .selectAll('.connection-handle')
            .data((node) => [
                { node, direction: 'top', x: 0, y: -node.height / 2 },
                { node, direction: 'right', x: node.width / 2, y: 0 },
                { node, direction: 'bottom', x: 0, y: node.height / 2 },
                { node, direction: 'left', x: -node.width / 2, y: 0 },
            ])
            .join('g')
            .attr('class', 'connection-handle graph-edit-control')
            .attr('data-graph-handle', 'connect')
            .attr('data-owner', (d) => d.node.id)
            .attr('data-direction', (d) => d.direction)
            .attr('role', 'button')
            .attr('aria-label', (d) => `Connect from ${d.node.label ?? d.node.id}, ${d.direction}`)
            .attr('transform', (d) => `translate(${d.x},${d.y})`);
        handles.append('circle').attr('r', 9);
        handles.append('path').attr('d', 'M-4,0H4M0,-4V4');
        endpointLayer = viewport.append('g').attr('class', 'graph-edit-control');
        drawPositions();
        highlight();
    }
    function drawPositions() {
        const lookup = new Map(state.layout.nodes.map((n) => [n.id, n]));
        const routes = new Map(
            state.layout.edges.map((e) => {
                if (
                    e.points?.length &&
                    !state.dragged.has(e.source) &&
                    !state.dragged.has(e.target)
                ) {
                    const pts = e.points,
                        mid = pts[Math.floor(pts.length / 2)];
                    return [
                        e.id,
                        {
                            d: d3
                                .line()
                                .x((p) => p.x)
                                .y((p) => p.y)(pts),
                            label: e.labelPoint ?? mid,
                        },
                    ];
                }
                return [e.id, curve(e, lookup, state.layout.edges)];
            }),
        );
        edgesSel.attr('d', (e) => routes.get(e.id).d);
        hitSel.attr('d', (e) => routes.get(e.id).d);
        nodesSel.attr('transform', (n) => `translate(${n.x},${n.y})`);
        edgeLabelPlacements = routes;
    }
    function positionLabels(activeEdges = new Set()) {
        if (!labelsSel || !state.layout) return;
        if (enterprise()) {
            const placements = placeEdgeLabels(
                state.layout.nodes,
                state.layout.edges,
                edgeLabelPlacements,
                (e) => measurementContext.measureText(e.label).width,
                activeEdges,
            );
            labelsSel
                .attr('x', (e) => placements.get(e.id)?.x ?? 0)
                .attr('y', (e) => placements.get(e.id)?.y ?? 0)
                .classed('overlap', (e) => !placements.get(e.id)?.clear);
        } else
            labelsSel
                .attr('x', (e) => edgeLabelPlacements.get(e.id).label.x)
                .attr('y', (e) => edgeLabelPlacements.get(e.id).label.y)
                .classed('overlap', false);
    }
    function fit() {
        if (!state.layout?.nodes.length) return;
        const { nodes } = state.layout;
        const left = Math.min(...nodes.map((n) => n.x - n.width / 2));
        const right = Math.max(...nodes.map((n) => n.x + n.width / 2));
        const top = Math.min(...nodes.map((n) => n.y - n.height / 2));
        const bottom = Math.max(...nodes.map((n) => n.y + n.height / 2));
        const { width, height } = svg.node().getBoundingClientRect();
        const margin = 18;
        const header = canvas.querySelector('.navigation-tools')?.offsetHeight ?? 0;
        const actions = canvas.querySelector('.canvas-actions:not([hidden])')?.offsetHeight ?? 0;
        const footer = canvas.querySelector('.canvas-footer')?.offsetHeight ?? 0;
        const insetTop = margin * 2 + header + actions;
        const insetBottom = margin + footer;
        const k = Math.min(
            1.25,
            Math.max(
                0.001,
                Math.min(
                    Math.max(1, width - margin * 2) / Math.max(1, right - left),
                    Math.max(1, height - insetTop - insetBottom) / Math.max(1, bottom - top),
                ),
            ),
        );
        const transform = d3.zoomIdentity
            .translate(
                width / 2 - (k * (left + right)) / 2,
                (height + insetTop - insetBottom) / 2 - (k * (top + bottom)) / 2,
            )
            .scale(k);
        const target = window.matchMedia('(prefers-reduced-motion: reduce)').matches
            ? svg
            : svg.transition().duration(260);
        target.call(zoom.transform, transform);
    }
    function highlight() {
        if (!nodesSel || !state.graph) return;
        const s = state.selected,
            term = (search?.value ?? '').trim().toLowerCase();
        const matching = new Set(),
            matchingEdges = new Set();
        if (term) {
            for (const n of state.graph.nodes)
                if ((n.label ?? n.id).toLowerCase().includes(term)) matching.add(n.id);
            for (const e of state.graph.edges)
                if (
                    [e.label, e.sourceLabel ?? e.source, e.targetLabel ?? e.target].some((v) =>
                        v.toLowerCase().includes(term),
                    )
                ) {
                    matchingEdges.add(e.id);
                    matching.add(e.source);
                    matching.add(e.target);
                }
        }
        let activeNodes = new Set(),
            activeEdges = new Set();
        if (s?.kind === 'node') {
            const hood = neighborhood(state.graph, s.id);
            activeNodes = hood.nodes;
            activeEdges = new Set(hood.edges.map((e) => e.id));
        } else if (s?.kind === 'edge') {
            const e = state.graph.edges.find((e) => e.id === s.id);
            if (e) {
                activeNodes = new Set([e.source, e.target]);
                activeEdges.add(e.id);
            }
        }
        const nodeDim = (n) => (!!term && !matching.has(n.id)) || (!!s && !activeNodes.has(n.id));
        const edgeDim = (e) =>
            (!!term && !matchingEdges.has(e.id)) || (!!s && !activeEdges.has(e.id));
        nodesSel
            .classed('dim', nodeDim)
            .classed('selected', (n) => s?.kind === 'node' && s.id === n.id)
            .selectAll('.connection-handle')
            .attr('tabindex', (d) =>
                state.design && s?.kind === 'node' && s.id === d.node.id ? 0 : -1,
            );
        const activePath =
            state.design && s?.kind === 'edge'
                ? edgesSel.filter((edge) => edge.id === s.id).node()
                : null;
        const endpoints = activePath
            ? ['source', 'target'].map((endpoint) => ({
                  endpoint,
                  point: activePath.getPointAtLength(
                      endpoint === 'source' ? 0 : activePath.getTotalLength(),
                  ),
              }))
            : [];
        endpointLayer
            .selectAll('circle')
            .data(endpoints, (d) => d.endpoint)
            .join('circle')
            .attr('class', 'edge-endpoint')
            .attr('data-graph-handle', 'reconnect')
            .attr('data-owner', s?.id ?? '')
            .attr('data-endpoint', (d) => d.endpoint)
            .attr('role', 'button')
            .attr('aria-label', (d) => `Reconnect relationship ${d.endpoint}`)
            .attr('tabindex', 0)
            .attr('r', 8)
            .attr('cx', (d) => d.point.x)
            .attr('cy', (d) => d.point.y);
        edgesSel
            .classed('dim', edgeDim)
            .classed('active', (e) => activeEdges.has(e.id))
            .attr('marker-end', (e) =>
                activeEdges.has(e.id) ? `url(#${arrows.active})` : `url(#${arrows.normal})`,
            );
        positionLabels(activeEdges);
        labelsSel.classed('dim', edgeDim).attr('display', function (e) {
            const mode = labels?.value ?? 'auto';
            return mode === 'none' ||
                (mode === 'focus' && !activeEdges.has(e.id)) ||
                (mode === 'auto' &&
                    ((s && !activeEdges.has(e.id)) ||
                        (!activeEdges.has(e.id) && d3.select(this).classed('overlap'))))
                ? 'none'
                : null;
        });
    }
    function startLive() {
        if (live()) {
            liveSimulation = createCardSimulation(
                state.layout.nodes,
                state.layout.edges,
                state.layout.spacing,
                true,
            ).on('tick', () => {
                drawPositions();
                highlight();
            });
        }
    }
    function pause() {
        liveSimulation?.stop();
    }
    function resume() {
        if (liveSimulation && liveSimulation.alpha() > liveSimulation.alphaMin())
            liveSimulation.restart();
    }
    function clearGraph() {
        viewport.selectAll('*').remove();
        nodesSel = edgesSel = hitSel = labelsSel = null;
        edgeLabelPlacements.clear();
    }
    return {
        render,
        highlight,
        fit,
        stopLive,
        startLive,
        pause,
        resume,
        clearGraph,
    };
}
