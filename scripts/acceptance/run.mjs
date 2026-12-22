import { ready } from './stack.mjs';

const all = [
  'account',
  'sso',
  'domain',
  'sending',
  'submission',
  'campaign',
  'workflow',
  'receiving',
  'crash',
  'restore',
  'upgrade',
];
const wanted = process.argv.slice(2);
const failed = [];
await ready();
for (const name of wanted.length ? wanted : all) {
  const { default: scenario } = await import(`./${name}.mjs`);
  const began = Date.now();
  try {
    await scenario();
    console.log(`passed  ${name}  ${((Date.now() - began) / 1000).toFixed(1)} s`);
  } catch (error) {
    failed.push(name);
    console.error(`failed  ${name}  ${error.stack ?? error}`);
  }
}
if (failed.length) {
  console.error(`Acceptance failed: ${failed.join(', ')}`);
  process.exit(1);
}
