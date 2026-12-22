'use client';

import { Plus } from 'lucide-react';
import { Button, IconButton } from '../ds/button';
import {
  SequenceCard,
  TriggerCard,
  type SequenceActions,
  type SequenceView,
} from './sequence-card';
import { addLabel } from './sequence-canvas';
import styles from './sequence-list.module.css';
import { treesOf, type Path, type Tree } from './sequence';

type Props = { view: SequenceView; actions: SequenceActions };

function PathRows({ path, view, actions }: Props & { path: Path }) {
  const { place, label, tree, joins } = path;
  const joined = joins && view.definition.steps.find(({ id }) => id === joins);
  return (
    <>
      {view.canAdd && (
        <li className={styles.between}>
          <IconButton
            label={addLabel(view, place, label)}
            size="sm"
            variant="outline"
            onClick={() => actions.add(place)}
          >
            <Plus size={16} aria-hidden="true" />
          </IconButton>
        </li>
      )}
      {tree ? (
        <TreeRows tree={tree} view={view} actions={actions} />
      ) : (
        <li className={styles.end}>
          {joined ? (
            <Button variant="ghost" size="sm" onClick={() => actions.focus(joined.id)}>
              Goes on to “{joined.name}”
            </Button>
          ) : (
            'End'
          )}
        </li>
      )}
    </>
  );
}

function TreeRows({ tree: { step, paths }, view, actions }: Props & { tree: Tree }) {
  return (
    <>
      <li>
        <SequenceCard id={step.id} view={view} actions={actions} />
      </li>
      {paths.length === 1
        ? paths.map((path) => (
            <PathRows key={path.place.branch} path={path} view={view} actions={actions} />
          ))
        : paths.map((path) => (
            <li key={path.place.branch} className={styles.branch}>
              <p className={styles.label}>{path.label}</p>
              <ol className={styles.list}>
                <PathRows path={path} view={view} actions={actions} />
              </ol>
            </li>
          ))}
    </>
  );
}

export function SequenceList(props: Props) {
  const { main, loose } = treesOf(props.view.definition);
  return (
    <ol className={styles.list} aria-label="Steps">
      <li className={styles.trigger}>
        <TriggerCard {...props} />
      </li>
      <PathRows path={main} {...props} />
      {loose.map((tree) => (
        <TreeRows key={tree.step.id} tree={tree} {...props} />
      ))}
    </ol>
  );
}
