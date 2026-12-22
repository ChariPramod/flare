import type { Workflow } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { localeName } from '../content-names';
import { payloadFields } from './payload';
import { fixFor } from './run-text';
import type { Simulation } from './simulated-steps';
import { isMessage, kindName } from './steps';

export type Fix = { label: string; href?: string; step?: string; tab?: string };
export type Problem = {
  key: string;
  stops: boolean;
  title: string;
  text: string;
  fix?: Fix;
};
export type LayoutRow = { identifier: string; name: string; current_version: number };
export type LanguageRow = { locale: string; missing: number };
type Provider = { channel: string; active: boolean };

export const carriesItself = (channel: string) => channel === 'in_app' || channel === 'email';
export const channelsWithout = (channels: string[], integrations: Provider[]) =>
  channels.filter(
    (channel) =>
      !carriesItself(channel) && !integrations.some((row) => row.active && row.channel === channel),
  );
export const connectHref = (channel: string) => `/integrations?channel=${channel}`;

const places: Record<string, (step: string) => Fix> = {
  domain_not_verified: () => ({ label: 'Open domains', href: '/domains' }),
  sender_missing: (step) => ({ label: 'Set the sender', step }),
};

export function readiness({
  workflow,
  simulation,
  refused,
  integrations = [],
  languages = [],
  layouts = [],
}: {
  workflow: Workflow;
  simulation?: Simulation;
  refused?: string;
  integrations?: Provider[];
  languages?: LanguageRow[];
  layouts?: LayoutRow[];
}): Problem[] {
  const { steps, workflowId, active } = workflow;
  const problems: Problem[] = [];
  if (!active)
    problems.push({
      key: 'inactive',
      stops: true,
      title: 'The workflow is off',
      text: 'Every trigger is refused until you turn it on.',
      fix: { label: 'Turn it on', tab: 'settings' },
    });
  if (!steps.length)
    problems.push({
      key: 'empty',
      stops: true,
      title: 'There is no step yet',
      text: 'A trigger would start a run that does nothing.',
      fix: { label: 'Add a step', tab: 'steps' },
    });
  if (refused)
    problems.push({
      key: 'sample',
      stops: false,
      title: 'The sample payload does not fit the schema',
      text: `${refused} Give that field an example in the schema, and the code below is right too.`,
      fix: { label: 'Edit the schema', tab: 'settings' },
    });
  const reported = new Set<string>();
  for (const { id, name, type, error } of simulation?.steps ?? []) {
    if (!error) continue;
    reported.add(id);
    const channel = kindName(type);
    problems.push(
      error.code === 'integration_missing'
        ? {
            key: `step:${id}`,
            stops: true,
            title: `No ${channel} provider`,
            text: `“${name}” fails, because nothing is connected that sends ${channel} messages.`,
            fix: { label: 'Connect a provider', href: connectHref(type) },
          }
        : {
            key: `step:${id}`,
            stops: true,
            title: `“${name}” would fail`,
            text: [error.message, fixFor(error, name)].filter(Boolean).join(' '),
            fix: places[error.code]?.(id) ?? { label: 'Edit this step', step: id },
          },
    );
  }
  for (const { stepId, name, type } of steps)
    if (isMessage(type) && !reported.has(stepId) && channelsWithout([type], integrations).length)
      problems.push({
        key: `step:${stepId}`,
        stops: true,
        title: `No ${kindName(type)} provider`,
        text: `“${name}” fails for everyone its condition lets through, because nothing is connected that sends ${kindName(type)} messages.`,
        fix: { label: 'Connect a provider', href: connectHref(type) },
      });
  const loose = payloadFields(workflow).filter((field) => field.breaks);
  if (loose.length) {
    const names = new Intl.ListFormat('en').format(loose.map(({ path }) => `\`${path}\``));
    problems.push({
      key: 'loose',
      stops: false,
      title:
        loose.length === 1 ? 'A value may be missing' : `${loose.length} values may be missing`,
      text: `A step prints ${names}, but the schema lets a trigger leave ${loose.length === 1 ? 'it' : 'them'} out. The step then fails.`,
      fix: { label: 'Require it', tab: 'settings' },
    });
  }
  for (const { locale, missing } of languages)
    if (missing > 0)
      problems.push({
        key: `language:${locale}`,
        stops: false,
        title: `${missing} ${missing === 1 ? 'text is' : 'texts are'} missing in ${localeName(locale)}`,
        text: 'People with this language get the English words instead.',
        fix: {
          label: 'Translate',
          href: `${hrefOf('translation', { id: locale, parent_id: workflowId })}&missing=1`,
        },
      });
  for (const { stepId, name, controlValues } of steps) {
    const layout = layouts.find(({ identifier }) => identifier === controlValues.layoutIdentifier);
    const used = Number(controlValues.layoutVersion ?? 1);
    if (layout && used < layout.current_version)
      problems.push({
        key: `layout:${stepId}`,
        stops: false,
        title: `“${name}” uses an older layout`,
        text: `It has version ${used} of ${layout.name}. The latest is version ${layout.current_version}.`,
        fix: { label: 'See the layout', href: hrefOf('layout', { id: layout.identifier }) },
      });
  }
  return problems;
}
