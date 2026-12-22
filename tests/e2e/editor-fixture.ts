import { randomUUID } from 'node:crypto';

type Row = Record<string, unknown>;
type Step = Row & { id: string; type: string };
type Reply = [value: unknown, status?: number];
type Store = Map<string, Row>;

const at = (minutes = 0) => new Date(Date.now() + minutes * 60000).toISOString();

function simulateWorkflow(workflow: Row, body: Row): Reply {
  if (body.subscriber_id === 'nobody') return [{ message: 'Subscriber not found' }, 404];
  const { active, steps } = workflow.definition as { active: boolean; steps: Row[] };
  const payload = body.payload as Row;
  return [
    {
      active,
      subscriber_id: body.subscriber_id,
      locale: 'en',
      steps: steps.map(({ stepId, name, type, controlValues }) => {
        const content = controlValues as Row;
        const step = { id: stepId, name, type, content: null, reason: null, error: null };
        if (type === 'delay')
          return { ...step, status: 'would_wait', content: { resumes_at: at(120) } };
        if (content.skip && payload.plan !== 'pro')
          return {
            ...step,
            status: 'skipped',
            reason: { code: 'condition', message: 'Its condition was not met.' },
          };
        if (JSON.stringify(content).includes('payload.trial') && !payload.trial)
          return {
            ...step,
            status: 'would_fail',
            error: {
              code: 'missing_variable',
              message: `The step "${stepId}" uses payload.trial in its body, but this run has no such value.`,
              step: stepId,
              field: 'body',
              variable: 'payload.trial',
            },
          };
        return { ...step, status: 'would_send', content };
      }),
    },
  ];
}

const stepsOf = (row: Row) => (row.definition as { steps: Step[] }).steps;

const runOf = (row: Row) => ({
  id: row.id,
  status: row.status === 'canceled' ? 'cancelled' : 'running',
  status_reason: row.status === 'canceled' ? 'canceled' : null,
  error: null,
  created_at: row.created_at,
  completed_at: row.status === 'canceled' ? at() : null,
  next_step_at: row.status === 'canceled' ? null : row.next_step_at,
  revision: row.revision,
  retry_of: null,
  contact: { id: row.contact_id, email: row.email },
  event: {
    id: null,
    name: (row.definition as { trigger: string }).trigger,
    payload: { plan: 'pro' },
  },
  steps: stepsOf(row).map(({ id, type }, index) => ({
    key: id,
    type: type === 'wait' ? 'delay' : type,
    status: index ? 'pending' : row.status === 'canceled' ? 'cancelled' : 'waiting',
    started_at: index ? null : row.created_at,
    completed_at: null,
    resumes_at: index ? null : row.next_step_at,
    output: null,
    error: null,
  })),
});

export function editorFixture(
  method: string,
  path: string,
  body: Row,
  workflows: Store,
  automations: Store,
  automationRuns: Store,
  triggers: Store,
  query: URLSearchParams,
): Reply | undefined {
  const [section, id = '', part, run = '', action] = path
    .split('/')
    .filter(Boolean)
    .map(decodeURIComponent);
  if (!path.startsWith('/')) return undefined;
  if (section === 'workflows') {
    const workflow = workflows.get(id);
    if (part === 'simulate' && workflow) return simulateWorkflow(workflow, body);
    if (part === 'runs' && action === 'cancel') {
      const trigger = triggers.get(run);
      if (trigger) trigger.status = 'canceled';
    }
    return undefined;
  }
  if (section !== 'automations') return undefined;
  const automation = automations.get(id);
  if (!automation) return [{ message: 'Automation not found' }, 404];
  const runs = [...automationRuns.values()].filter((row) => row.automation_id === id);
  if (part === 'runs' && !run) {
    const limit = Number(query.get('limit') ?? 20);
    const rows = runs
      .toReversed()
      .map((row) => {
        const { id, status, error, contact, created_at, completed_at, next_step_at } = runOf(row);
        const current_step = status === 'running' ? row.current_step : null;
        return { id, status, error, contact, created_at, completed_at, next_step_at, current_step };
      })
      .filter(
        ({ status, contact }) =>
          (!query.get('status') || query.get('status') === status) &&
          String(contact.email).includes((query.get('q') ?? '').toLowerCase()),
      );
    const start = rows.findIndex(({ id }) => id === query.get('after')) + 1;
    return [
      {
        object: 'list',
        has_more: rows.length > start + limit,
        data: rows.slice(start, start + limit),
      },
    ];
  }
  if (part === 'runs') {
    const found = automationRuns.get(run);
    if (!found) return [{ message: 'Run not found' }, 404];
    if (action === 'cancel') found.status = 'canceled';
    return [runOf(found)];
  }
  if (part === 'stats') {
    const count = (status: string) => runs.filter((row) => row.status === status).length;
    return [
      {
        runs: {
          total: runs.length,
          running: count('waiting'),
          completed: 0,
          failed: 0,
          cancelled: count('canceled'),
          skipped: 0,
          goal_reached: 0,
        },
        steps: stepsOf(automation).map(({ id: key, type }, index) => ({
          key,
          type,
          entered: index ? 0 : runs.length,
          completed: 0,
          waiting: index ? 0 : count('waiting'),
          failed: 0,
          skipped: 0,
        })),
      },
    ];
  }
  if (part === 'simulate')
    return [
      {
        status: 'completed',
        emails: [],
        steps: stepsOf(automation).map(({ id: key, type }) => ({
          key,
          type: type === 'wait' ? 'delay' : type,
          status: 'completed',
          started_at: at(),
          completed_at: at(2),
          output: null,
        })),
      },
    ];
  if (part === 'stop') {
    automation.enabled = false;
    if (!body.drain) for (const row of runs) row.status = 'canceled';
    return [automation];
  }
  if (part === 'duplicate') {
    const copy = {
      ...structuredClone(automation),
      id: randomUUID(),
      identifier: `${String(automation.identifier)}-copy`,
      name: `${String(automation.name)} copy`,
      enabled: false,
      revision: 1,
    };
    automations.set(copy.id, copy);
    return [{ id: copy.id }];
  }
  if (method === 'DELETE') {
    automations.delete(id);
    return [{ id, deleted: true }];
  }
  return undefined;
}
