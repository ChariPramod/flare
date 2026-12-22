'use client';

import '@xyflow/react/dist/base.css';
import {
  Background,
  Panel,
  ReactFlow,
  useReactFlow,
  useStore,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { Maximize, Minus, Plus, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, IconButton } from '../ds/button';
import { durations, useReducedMotion } from '../ds/motion';
import { StepCard, type StepActions, type StepCardProps } from './step-card';
import { stepCondition, type Step } from './steps';
import styles from './workflow-canvas.module.css';

const width = 304;
const gap = 48;
const top = 24;
const triggerHeight = 56;
const endHeight = 28;
const heightOf = (step: Step) => (stepCondition(step) ? 104 : 80);

type Link = { add?: () => void; label?: string; words?: string };
type StepNode = Node<StepCardProps & { link: Link; dragged: boolean }, 'step'>;
type EdgeNode = Node<{ text: string; link: Link; onCode: () => void }, 'trigger'>;
type EndNode = Node<Record<string, never>, 'end'>;
type AnyNode = StepNode | EdgeNode | EndNode;

function Connector({ link: { add, label, words } }: { link: Link }) {
  return (
    <span className={`nodrag ${styles.connector}`} style={{ height: gap }}>
      {add &&
        (words ? (
          <Button
            size="sm"
            variant="outline"
            className={styles.first}
            leading={<Plus size={16} aria-hidden="true" />}
            onClick={add}
          >
            {words}
          </Button>
        ) : (
          <button type="button" aria-label={label} className={styles.add} onClick={add}>
            <Plus size={14} aria-hidden="true" />
          </button>
        ))}
    </span>
  );
}

const nodeTypes = {
  trigger: ({ data }: NodeProps<EdgeNode>) => (
    <div className={styles.trigger} data-tour="workflows-start">
      <Zap size={16} aria-hidden="true" />
      <span className={styles.triggerWords}>
        <span>Your app triggers it</span>
        <code>{data.text}</code>
      </span>
      <Button size="xs" variant="ghost" className="nodrag" onClick={data.onCode}>
        Get the code
      </Button>
      <Connector link={data.link} />
    </div>
  ),
  step: ({ data: { link, dragged, ...card } }: NodeProps<StepNode>) => (
    <div className={styles.step} data-dragged={dragged || undefined}>
      <StepCard {...card} />
      {!dragged && <Connector link={link} />}
    </div>
  ),
  end: () => <div className={styles.end}>End</div>,
};

export function CanvasControls({ whole, duration }: { whole: string; duration: number }) {
  const flow = useReactFlow();
  return (
    <Panel position="bottom-left" className={styles.controls}>
      <IconButton label="Zoom out" size="sm" onClick={() => void flow.zoomOut({ duration })}>
        <Minus size={16} aria-hidden="true" />
      </IconButton>
      <IconButton label="Zoom in" size="sm" onClick={() => void flow.zoomIn({ duration })}>
        <Plus size={16} aria-hidden="true" />
      </IconButton>
      <IconButton
        label={whole}
        size="sm"
        onClick={() => void flow.fitView({ duration, maxZoom: 1, padding: 0.1 })}
      >
        <Maximize size={16} aria-hidden="true" />
      </IconButton>
    </Panel>
  );
}

function View({ reveal, tops }: { reveal: number; tops: { y: number; height: number }[] }) {
  const flow = useReactFlow();
  const reduced = useReducedMotion();
  const room = useStore((state) => state.width);
  const tall = useStore((state) => state.height);
  const wasRoom = useRef(0);
  const duration = reduced ? 0 : durations[4];
  useEffect(() => {
    if (!room || room === wasRoom.current) return;
    const { y, zoom } = flow.getViewport();
    const first = !wasRoom.current;
    wasRoom.current = room;
    void flow.setViewport({ x: (room - width * zoom) / 2, y: first ? top : y, zoom });
  }, [flow, room]);
  const target = tops[reveal];
  const from = target?.y;
  const height = target?.height;
  useEffect(() => {
    if (from === undefined || height === undefined || !tall) return;
    const { x, y, zoom } = flow.getViewport();
    const above = from * zoom + y;
    const below = (from + height) * zoom + y;
    const next =
      above < top
        ? top - from * zoom
        : below > tall - top
          ? tall - top - (from + height) * zoom
          : y;
    if (next !== y) void flow.setViewport({ x, y: next, zoom }, { duration });
  }, [flow, from, height, reveal, tall, duration]);
  return <CanvasControls whole="Show the whole workflow" duration={duration} />;
}

export function WorkflowCanvas({
  id,
  steps,
  selected,
  focused,
  editable,
  full,
  actions,
  onCode,
}: {
  id: string;
  steps: Step[];
  selected: number | null;
  focused: number | null;
  editable: boolean;
  full: boolean;
  actions: StepActions;
  onCode: () => void;
}) {
  const [drag, setDrag] = useState<{ index: number; y: number; to: number }>();
  const order = steps.map((_, index) => index);
  if (drag) {
    order.splice(drag.index, 1);
    order.splice(drag.to, 0, drag.index);
  }
  const start = triggerHeight + gap;
  const tops: { y: number; height: number }[] = [];
  let y = start;
  for (const index of order) {
    const height = heightOf(steps[index]!);
    tops[index] = { y, height };
    y += height + gap;
  }
  const canAdd = editable && !full && !drag;
  const nodes: AnyNode[] = [
    {
      id: 'trigger',
      type: 'trigger',
      position: { x: 0, y: 0 },
      width,
      height: triggerHeight,
      draggable: false,
      style: { pointerEvents: 'all' },
      data: {
        text: id,
        onCode,
        link: {
          add: canAdd ? () => actions.add(0) : undefined,
          label: 'Add step at start',
          words: steps.length ? undefined : 'Add first step',
        },
      },
    },
    ...steps.map((step, index): StepNode => {
      const dragged = drag?.index === index;
      return {
        id: `step:${step.stepId || index}`,
        type: 'step',
        position: { x: 0, y: dragged ? drag.y : tops[index]!.y },
        width,
        height: tops[index]!.height,
        draggable: editable && steps.length > 1,
        zIndex: dragged ? 2 : 1,
        style: { pointerEvents: 'all' },
        data: {
          step,
          index,
          count: steps.length,
          selected: index === selected,
          editable,
          full,
          actions,
          dragged,
          link: {
            add: canAdd ? () => actions.add(index + 1) : undefined,
            label: `Add step after ${step.name}`,
          },
        },
      };
    }),
    {
      id: 'end',
      type: 'end',
      position: { x: width / 2 - 32, y: y + (steps.length ? 0 : gap / 2) },
      width: 64,
      height: endHeight,
      draggable: false,
      data: {},
    },
  ];
  const placeAt = (index: number, at: number) => {
    const middle = at + tops[index]!.height / 2;
    return order.filter(
      (other) => other !== index && tops[other]!.y + tops[other]!.height / 2 < middle,
    ).length;
  };
  const indexOf = (node: AnyNode) => (node.type === 'step' ? node.data.index : -1);
  return (
    <div className={styles.canvas} data-dragging={drag ? '' : undefined}>
      <ReactFlow<AnyNode>
        aria-label="Workflow canvas"
        nodes={nodes}
        edges={[]}
        nodeTypes={nodeTypes}
        nodesConnectable={false}
        nodesFocusable={false}
        elementsSelectable={false}
        disableKeyboardA11y
        deleteKeyCode={null}
        nodeDragThreshold={5}
        panOnScroll
        minZoom={0.35}
        maxZoom={1.5}
        translateExtent={[
          [-width * 1.5, -240],
          [width * 2.5, y + 320],
        ]}
        proOptions={{ hideAttribution: true }}
        onNodeDrag={(_, node) => {
          const index = indexOf(node);
          if (index < 0) return;
          setDrag({ index, y: node.position.y, to: placeAt(index, node.position.y) });
        }}
        onNodeDragStop={() => {
          if (drag && drag.to !== drag.index) actions.move(drag.index, drag.to);
          setDrag(undefined);
        }}
      >
        <Background gap={20} size={1.5} color="var(--color-line-strong)" />
        <View reveal={drag ? -1 : (focused ?? selected ?? -1)} tops={tops} />
      </ReactFlow>
    </div>
  );
}
