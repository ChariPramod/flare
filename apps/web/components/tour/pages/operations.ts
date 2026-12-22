import type { PageTour } from '../types';

export const operationsTours: PageTour[] = [
  {
    page: 'overview',
    summary: 'What your code sent this week, and what needs you now.',
    how: [
      'No email yet? The first request is here, ready to copy.',
      'Press a number to see the emails it counts.',
      'Read “Needs attention” first when something is wrong.',
    ],
    focus: 'overview-state',
    steps: [
      {
        target: 'overview-state',
        title: 'May this environment send?',
        text: 'Access, allowance and domains, side by side. In Capture mode nothing leaves: every email stays in the test inbox, so you can try your code safely.',
        action: { label: 'Open delivery mode', href: '/settings/sending' },
      },
      {
        target: 'overview-outcomes',
        title: 'Seven days in three numbers',
        text: 'Sent, delivered, not delivered. Each number opens the exact list of emails behind it.',
      },
      {
        target: 'overview-attention',
        title: 'What needs you',
        text: 'Emails that are held, failed, bounced or marked as spam. Open one to read why, and what to do about it.',
      },
    ],
  },
  {
    page: 'logs',
    summary: 'Every request to the API: what was asked, and what Flare answered.',
    how: [
      'An error in your code? Find the request and read the answer in plain words.',
      'Follow live while you run your code.',
      'Open a request to see the email it made.',
    ],
    focus: 'logs-list',
    steps: [
      {
        target: 'logs-source',
        title: 'Your code, not the dashboard',
        text: 'The dashboard uses the same API as you. This list starts with the requests that came with an API key, so yours are easy to find.',
      },
      {
        target: 'logs-live',
        title: 'Watch while you try',
        text: 'Switch this on and run your code. New requests appear on top within two seconds.',
      },
      {
        target: 'logs-view',
        title: 'Errors, grouped',
        text: 'The same mistake is counted once, with how often it happened and when. Begin here when someone says “the emails do not arrive”.',
        action: { label: 'See the errors', href: '/logs?view=errors' },
      },
      {
        target: 'logs-list',
        title: 'Open a request',
        text: 'A row opens the full request: the key it used, both bodies, the reason of an error with the fix, and the same call as code.',
      },
    ],
    detail: [
      {
        target: 'logs-facts',
        title: 'Who asked, and when',
        text: 'The key, the time it took, and every other request to the same address.',
      },
      {
        target: 'logs-code',
        title: 'Take it with you',
        text: 'The same request in Node, cURL or Python. It keeps its idempotency key, so running it again does not send twice.',
      },
    ],
  },
  {
    page: 'webhooks',
    summary: 'Flare tells your server what happens to each email.',
    how: [
      'Add the address of your server and choose the events.',
      'Send a test event and read the answer it gave.',
      'Check the signature. The code is ready in Node and Python.',
    ],
    focus: 'webhooks-list',
    steps: [
      {
        target: 'webhooks-list',
        title: 'Your endpoints',
        text: 'One row for each address, with the share of events it took in the last 24 hours. Open one to see each attempt.',
      },
      {
        target: 'webhooks-view',
        title: 'Every event, with an example',
        text: 'Events shows what Flare can send, the exact payload, and who gets it. You can send any of them to yourself as a test.',
        action: { label: 'See the events', href: '/webhooks?view=events' },
      },
      {
        target: 'webhooks-view',
        title: 'Receive events on your laptop',
        text: 'No public address needed: the command line tool passes live events on to your own machine. The receiver that checks the signature is there too.',
        code: { language: 'bash', code: 'flare listen --forward-to http://127.0.0.1:3000' },
        action: { label: 'See how', href: '/webhooks?view=receive' },
      },
      {
        target: 'webhooks-deliveries',
        title: 'Did it arrive?',
        text: 'Each delivery keeps every attempt and the answer of your server. Filter by event or result, then send it again.',
      },
    ],
    detail: [
      {
        target: 'webhooks-health',
        title: 'Is it healthy?',
        text: 'How many events your server took in the last 24 hours, how fast it answered, and what still waits.',
      },
      {
        target: 'webhooks-deliveries',
        title: 'Send again what failed',
        text: 'After you repair your server, one press sends every failed event again. Each keeps its ID, so your code can skip repeats.',
      },
    ],
  },
  {
    page: 'alerts',
    summary: 'Know about a problem before your users tell you.',
    how: [
      'Switch on a ready-made rule with one press.',
      'An open alert leads to the emails behind it.',
      'Look at the history to see what happened before.',
    ],
    focus: 'alerts-ready',
    steps: [
      {
        target: 'alerts-ready',
        title: 'Start with the ready-made rules',
        text: 'Each one has a limit that mailbox providers care about. One press switches it on and sends you an email when the limit is reached.',
      },
      {
        target: 'alerts-open',
        title: 'What is wrong right now',
        text: 'An open alert links to the emails or the webhook behind it, for the time it happened. It closes by itself when the number is back to normal.',
      },
      {
        target: 'alerts-rules',
        title: 'Is the rule too noisy?',
        text: 'Open a rule to see how often it would have alerted in the last seven days, then raise or lower its limit.',
      },
      {
        target: 'alerts-history',
        title: 'What happened before',
        text: 'Every alert that closed, how long it lasted, and the emails of that time.',
      },
    ],
  },
  {
    page: 'monitoring',
    summary: 'What happens to your email right now, from your request to the mailbox.',
    how: [
      'Choose a domain and a period at the top.',
      'Press a bar, a provider or a number to see its emails.',
      'Use “Tell me when this rises” to stop watching.',
    ],
    focus: 'monitoring-volume',
    steps: [
      {
        target: 'monitoring-volume',
        title: 'Every bar opens its emails',
        text: 'Press the red part of a day to see what bounced or failed on that day.',
      },
      {
        target: 'monitoring-providers',
        title: 'Is it one mailbox provider?',
        text: 'When only one provider bounces or is slow, the problem is between you and them. Its name opens the emails you sent there.',
      },
      {
        target: 'monitoring-outcomes',
        title: 'Each outcome on its own',
        text: 'Choose a number to chart it, open its emails, or get a message when it rises.',
      },
      {
        target: 'monitoring-reasons',
        title: 'Why emails bounced',
        text: 'The answers of the receiving servers, most common first, in plain words.',
      },
    ],
  },
  {
    page: 'metrics',
    summary: 'Delivery and engagement over the days you choose, and what makes the difference.',
    how: [
      'Choose the days, a domain, a workflow or a tag.',
      'Compare domains, templates, campaigns, keys or tags.',
      'Save the table as a file.',
    ],
    focus: 'metrics-compare',
    steps: [
      {
        target: 'metrics-choose',
        title: 'Choose what to count',
        text: 'Days, domain, channel, workflow and tag. The address of the page keeps your choice, so you can share it.',
      },
      {
        target: 'metrics-totals',
        title: 'From a rate to its emails',
        text: 'Each number opens the emails behind it, such as the ones that bounced in these days.',
      },
      {
        target: 'metrics-compare',
        title: 'Find what is different',
        text: 'One template with a low open rate, or one key that bounces: compare them side by side and save the table for a report.',
      },
    ],
  },
  {
    page: 'dead-letters',
    summary: 'Work that Flare gave up on, grouped by what went wrong.',
    how: [
      'Open a cause to read what it means.',
      'Repair it: an integration, a server, an address.',
      'Try everything with that cause again, in one press.',
    ],
    focus: 'dead-letters-list',
    steps: [
      {
        target: 'dead-letters-causes',
        title: 'One cause, many failures',
        text: 'Failures with the same reason stand together, so you repair one thing instead of reading a hundred rows.',
      },
      {
        target: 'dead-letters-list',
        title: 'Open one, or try some again',
        text: 'A row explains the failure and leads to the email, webhook or run. Mark several to try them again together. Steps that worked are not repeated.',
      },
    ],
  },
];
