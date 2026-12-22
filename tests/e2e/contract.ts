import { readFileSync } from 'node:fs';
import { Ajv, type ValidateFunction } from 'ajv';
import formats from 'ajv-formats';

type Schema = { properties: Record<string, Schema> };
type Contract = {
  paths: Record<
    string,
    { post: { requestBody: { content: { 'application/json': { schema: Schema } } } } }
  >;
};

const contract = JSON.parse(readFileSync('docs/api/openapi.json', 'utf8'), (_key, value) => {
  if (value?.nullable === true && value.enum?.[0] === 'null') return { type: 'null' };
  if (value?.exclusiveMinimum !== true) return value;
  const { minimum, ...rest } = value;
  return { ...rest, exclusiveMinimum: minimum };
}) as Contract;
const ajv = new Ajv();
formats(ajv);

const bodyOf = (path: string) =>
  contract.paths[path]!.post.requestBody.content['application/json'].schema;
const problems = (check: ValidateFunction) =>
  ajv.errorsText(check.errors, { dataVar: '' }).trim();

function parser<T>(schema: Schema) {
  const check = ajv.compile<T>(schema);
  return (value: unknown): T => {
    if (check(value)) return value;
    throw new Error(problems(check));
  };
}

export type Contact = {
  email: string;
  first_name: string;
  last_name: string;
  properties: Record<string, unknown>;
  unsubscribed?: boolean;
};
const contactBody = parser<Partial<Contact> & { email: string }>(bodyOf('/v1/contacts'));
export function parseContact(value: unknown): Contact {
  const contact = contactBody(value);
  return {
    first_name: '',
    last_name: '',
    properties: {},
    ...contact,
    email: contact.email.toLowerCase(),
  };
}

export type TemplateContent = {
  subject: string;
  html: string;
  text?: string;
  variables: Record<string, unknown>;
};
const templateBody = parser<Omit<TemplateContent, 'variables'>>(
  bodyOf('/v1/template-preview').properties.content!,
);
export const parseTemplate = (value: unknown): TemplateContent => ({
  variables: {},
  ...templateBody(value),
});

type WorkflowBody = { workflowId: string; name: string; steps: Record<string, unknown>[] };
const workflowBody = parser<WorkflowBody>(bodyOf('/v1/workflows'));
export function parseWorkflow(value: unknown) {
  const workflow = workflowBody(value);
  return {
    description: '',
    tags: [],
    severity: 'none',
    active: true,
    critical: false,
    payloadSchema: { type: 'object' },
    defaults: {},
    preferences: {},
    ...workflow,
    steps: workflow.steps.map((step) => ({ controlValues: {}, ...step })),
  };
}

type AutomationStep = {
  id: string;
  type: string;
  next?: string | null;
  on_timeout?: string | null;
  then?: string | null;
  else?: string | null;
};
export type Automation = { trigger: string; entry: string; steps: AutomationStep[] };
const automationBody = parser<Automation>(bodyOf('/v1/automations').properties.definition!);
export function parseAutomation(value: unknown): Automation {
  const automation = automationBody(value);
  const steps = new Map(automation.steps.map((step) => [step.id, step]));
  const reached = new Set<string>();
  const ahead = [automation.entry];
  while (ahead.length) {
    const id = ahead.pop()!;
    if (reached.has(id)) continue;
    const step = steps.get(id);
    if (!step) throw new Error(`Step ${id} is missing`);
    reached.add(id);
    for (const target of [step.next, step.on_timeout, step.then, step.else])
      if (target) ahead.push(target);
  }
  if (reached.size !== automation.steps.length)
    throw new Error('Every step needs its own ID and a way from the entry');
  return automation;
}
