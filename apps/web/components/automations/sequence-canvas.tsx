'use client';

import '@xyflow/react/dist/base.css';
import {
  Background,
  ReactFlow,
  useReactFlow,
  useStore,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { Plus } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { durations, useReducedMotion } from '../ds/motion';
import { CanvasControls } from '../workflows/workflow-canvas';
import canvas from '../workflows/workflow-canvas.module.css';
import { cardWidth, endSize, layoutOf, wirePath, type Box, type Wire } from './layout';
import styles from './sequence-canvas.module.css';
import {
  SequenceCard,
  TriggerCard,
  type SequenceActions,
  type SequenceView,
} from './sequence-card';
import { triggerId, type Definition, type Place } from './sequence';

const top = 24;

export const addLabel = (
  { definition }: { definition: Definition },
  { from }: Place,
  label?: string,
) => {
  const name = definition.steps.find(({ id }) => id === from)?.name;
  if (from === null) return 'Add step at start';
  return label ? `Add step after ${name}: ${label}` : `Add step after ${name}`;
};

type CardNode = Node<{ id: string; view: SequenceView; actions: SequenceActions }, 'card'>;
type WiresNode = Node<
  { wires: Wire[]; width: number; height: number; view: SequenceView; actions: SequenceActions },
  'wires'
>;
type AnyNode = CardNode | WiresNode;

const nodeTypes = {
  card: ({ data: { id, view, actions } }: NodeProps<CardNode>) =>
    id === triggerId ? (
      <TriggerCard view={view} actions={actions} />
    ) : (
      <SequenceCard id={id} view={view} actions={actions} />
    ),
  wires: ({ data: { wires, width, height, view, actions } }: NodeProps<WiresNode>) => (
    <div className={styles.wires}>
      <svg width={width} height={height} aria-hidden="true">
        {wires.map(({ points }, index) => (
          <path key={index} d={wirePath(points)} />
        ))}
      </svg>
      {wires.map(({ place, points, label, add, ends }) => {
        const [x, y] = points.at(-1)!;
        return (
          <div key={`${place.from}/${place.branch}`}>
            {label && (
              <span className={styles.label} style={{ left: label.x, top: label.y }}>
                {label.text}
              </span>
            )}
            {view.canAdd && (
              <button
                type="button"
                aria-label={addLabel(view, place, label?.text)}
                className={`nodrag ${canvas.add} ${styles.add}`}
                style={{ left: add.x - 12, top: add.y - 12 }}
                onClick={() => actions.add(place)}
              >
                <Plus size={14} aria-hidden="true" />
              </button>
            )}
            {ends && (
              <span
                className={`${canvas.end} ${styles.end}`}
                style={{ left: x - endSize.width / 2, top: y, ...endSize }}
              >
                End
              </span>
            )}
          </div>
        );
      })}
    </div>
  ),
};

function View({ box, middle, total }: { box?: Box; middle: number; total: number }) {
  const flow = useReactFlow();
  const reduced = useReducedMotion();
  const room = useStore((state) => state.width);
  const tall = useStore((state) => state.height);
  const placed = useRef(false);
  const duration = reduced ? 0 : durations[4];
  const { x: left, y: from, height } = box ?? {};
  useEffect(() => {
    if (!room || placed.current) return;
    placed.current = true;
    const whole = Math.min(1, (room - 2 * top) / total);
    const fits = whole >= 0.65;
    const zoom = fits ? whole : 0.8;
    const centred = room / 2 - middle * zoom;
    const inside = Math.max(top, Math.min(centred, room - top - total * zoom));
    void flow.setViewport({ x: fits ? inside : centred, y: top, zoom });
  }, [flow, room, middle, total]);
  useEffect(() => {
    if (left === undefined || from === undefined || height === undefined || !tall || !room) return;
    const { x, y, zoom } = flow.getViewport();
    const keep = (start: number, size: number, offset: number, space: number) => {
      const begin = start * zoom + offset;
      const end = begin + size * zoom;
      if (begin < top) return offset + top - begin;
      return end > space - top ? offset - (end - space + top) : offset;
    };
    const next = { x: keep(left, cardWidth, x, room), y: keep(from, height, y, tall), zoom };
    if (next.x !== x || next.y !== y) void flow.setViewport(next, { duration });
  }, [flow, left, from, height, room, tall, duration]);
  return <CanvasControls whole="Show the whole automation" duration={duration} />;
}

export function SequenceCanvas({
  view,
  focused,
  actions,
}: {
  view: SequenceView;
  focused: string | null;
  actions: SequenceActions;
}) {
  const { definition, problems, selected } = view;
  const { boxes, wires, width, height } = layoutOf(definition, (id) =>
    problems.has(id) ? 104 : 80,
  );
  const start = boxes.get(triggerId)!;
  const inOrder = [...boxes].sort(([, a], [, b]) => a.y - b.y || a.x - b.x);
  const nodes: AnyNode[] = [
    {
      id: 'wires',
      type: 'wires',
      position: { x: 0, y: 0 },
      width,
      height,
      zIndex: 0,
      style: { pointerEvents: 'none' },
      data: { wires, width, height, view, actions },
    },
    ...inOrder.map(([id, box]): CardNode => ({
      id,
      type: 'card',
      position: { x: box.x, y: box.y },
      width: cardWidth,
      height: box.height,
      zIndex: 1,
      style: { pointerEvents: 'all' },
      data: { id, view, actions },
    })),
  ];
  return (
    <div className={canvas.canvas}>
      <ReactFlow<AnyNode>
        aria-label="Automation canvas"
        nodes={nodes}
        edges={[]}
        nodeTypes={nodeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        nodesFocusable={false}
        elementsSelectable={false}
        disableKeyboardA11y
        deleteKeyCode={null}
        panOnScroll
        minZoom={0.35}
        maxZoom={1.5}
        translateExtent={[
          [-cardWidth * 1.5, -240],
          [width + cardWidth * 1.5, height + 320],
        ]}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={20} size={1.5} color="var(--color-line-strong)" />
        <View
          box={boxes.get(focused ?? selected ?? '')}
          middle={start.x + cardWidth / 2}
          total={width}
        />
      </ReactFlow>
    </div>
  );
}
