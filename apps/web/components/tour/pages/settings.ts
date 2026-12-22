import type { PageTour } from '../types';

export const settingsTours: PageTour[] = [
  {
    page: 'api-keys',
    summary: 'The keys your applications use to send email and call the API.',
    how: [
      'Press Create API key and choose what it may do.',
      'Copy the key once and keep it in a secret store.',
      'Open a key to see what it did, and to rotate it.',
    ],
    focus: 'keys-list',
    steps: [
      {
        target: 'keys-list',
        title: 'Which key is which',
        text: 'Flare keeps only the first letters of a key. Last used tells you if an application still needs it. A badge points out keys that are unused, old or too powerful.',
      },
      {
        target: 'keys-head',
        title: 'Give each application its own key',
        text: 'Choose Sending only unless it has to read data too. You can also tie a key to one domain, to a few addresses and to an end date.',
      },
      {
        target: 'keys-list',
        title: 'Use it',
        text: 'Put the key in an environment variable and send it as a bearer token. Over SMTP it is the password.',
        code: {
          language: 'bash',
          code: 'export FLARE_API_KEY="fl_…"\ncurl https://your-flare-address/v1/me \\\n  -H "Authorization: Bearer $FLARE_API_KEY"',
        },
      },
      {
        target: 'keys-list',
        title: 'Look inside a key',
        text: 'Open a row to see its requests, its errors and the emails it sent, each one a link. Below that is code that uses the key, and everything connected to it.',
      },
      {
        target: 'keys-list',
        title: 'Replace a key without a break',
        text: 'Rotate makes a new key and lets the old one work for as long as you choose. Put the new key in your application before that time ends.',
      },
    ],
  },
  {
    page: 'environments',
    summary: 'Development to try things, Production to send for real, side by side.',
    how: [
      'Compare the settings and what each one holds.',
      'Press Switch to work in the other one.',
      'Read what is different about Production before you send from it.',
    ],
    focus: 'environments-compare',
    steps: [
      {
        target: 'environments-compare',
        title: 'Compare them line by line',
        text: 'Switch on Only what differs to find why something works in one environment and not in the other. The names on the left open the page where you change it.',
      },
      {
        target: 'environments-missing',
        title: 'Find what is missing',
        text: 'This lists domains, keys, webhooks, templates and workflows that exist in only one of them. It is the first thing to check before you go live.',
      },
      {
        target: 'environments-rules',
        title: 'Production has more rules',
        text: 'You write templates and workflows in Development and publish them. Domains and keys are not copied, so create those in Production too.',
      },
      {
        title: 'Copy the settings',
        text: 'Settings, As code shows what differs between two environments and brings one into the other after you have read it.',
        action: { label: 'Open As code', href: '/settings/code#copy' },
      },
    ],
  },
  {
    page: 'team',
    summary: 'The people who can sign in to this workspace, and what each may do.',
    how: [
      'Press Invite member and choose a role.',
      'Change a role in the list. It works at once.',
      'Press See changes to read what someone did.',
    ],
    focus: 'team-people',
    steps: [
      {
        target: 'team-people',
        title: 'Who has access',
        text: 'Every person, their role and when they joined. See changes opens the audit log for that person only.',
      },
      {
        target: 'team-head',
        title: 'Invite someone',
        text: 'They get a private link that works once, for seven days, and choose their own password. Open invitations stay below the list, where you can send or revoke them.',
      },
      {
        target: 'team-roles',
        title: 'Pick the smallest role that works',
        text: 'A viewer only reads. An editor sends and changes things. An admin also publishes to Production and manages the team. Only an owner can make another owner.',
      },
    ],
  },
  {
    page: 'settings',
    summary: 'How this environment behaves, how your code connects to it, and your own account.',
    how: [
      'Choose a part on the left. Each has its own address.',
      'Change a setting. The page says what happens at once.',
      'Press API request to do the same from code.',
    ],
    focus: 'settings-parts',
    steps: [
      {
        target: 'settings-parts',
        title: 'Nine parts in four groups',
        text: 'You holds your account, Workspace this environment, Developers what your code needs, and History who changed what.',
      },
      {
        target: 'settings-preferences',
        title: 'Your own choices',
        text: 'Pick the theme, the view that opens first and the language of the code samples. They are kept in this browser.',
      },
      {
        target: 'settings-parts',
        title: 'Decide where email goes',
        text: 'Under Sending you choose if email reaches real people, goes to one address of yours, or stays in the test inbox. The default sender is there too.',
        action: { label: 'Open Sending', href: '/settings/sending' },
      },
      {
        target: 'settings-parts',
        title: 'Connect your code',
        text: 'API and SMTP has every address, port and limit with a copy button, a .env file and samples you can paste.',
        action: { label: 'Open API and SMTP', href: '/settings/api' },
      },
      {
        target: 'settings-parts',
        title: 'Try any request',
        text: 'The API console sends real requests as you, in this environment, and shows the answer. It asks before it sends mail or deletes.',
        action: { label: 'Open the API console', href: '/settings/console' },
      },
    ],
    detail: [
      {
        part: 'account',
        target: 'settings-preferences',
        title: 'Your own choices',
        text: 'Pick the theme, the view that opens first and the language of the code samples. They are kept in this browser.',
      },
      {
        part: 'security',
        title: 'Protect your account',
        text: 'Change your password, turn on two-factor authentication and keep the recovery codes somewhere safe. The operator area only opens with two-factor authentication.',
      },
      {
        part: 'workspace',
        target: 'settings-organization',
        title: 'Names people will see',
        text: 'The name of the organization is in every invitation. Below it are your environments: each has its own domains, keys, contacts and emails.',
        action: { label: 'Compare the environments', href: '/environments' },
      },
      {
        part: 'sending',
        target: 'settings-delivery',
        title: 'Decide where email goes',
        text: 'Live reaches real people. Redirect sends everything to one address of yours. Capture keeps it in the test inbox. The page asks before a change starts sending to real people.',
        action: { label: 'Open the test inbox', href: '/test-inbox' },
      },
      {
        part: 'sending',
        target: 'settings-default-sender',
        title: 'Leave the sender out of your code',
        text: 'An email that does not say who it is from uses this one, with the API and over SMTP. The address needs a verified domain.',
        action: { label: 'Open Domains', href: '/domains' },
      },
      {
        part: 'sending',
        target: 'settings-limits',
        title: 'How much you can send',
        text: 'What this workspace may send in a day and in a minute, and how much of it is used.',
        action: { label: 'See what was sent', href: '/metrics' },
      },
      {
        part: 'privacy',
        target: 'settings-content',
        title: 'Keep content, or do not',
        text: 'Keep the text of your emails for a number of days, or delete it as soon as an email has left. The list of emails and their events stays.',
      },
      {
        part: 'privacy',
        target: 'settings-logs',
        title: 'How long logs stay',
        text: 'Choose if a request log keeps the body and the answer, and after how many days it is deleted.',
        action: { label: 'Open Logs', href: '/logs' },
      },
      {
        part: 'api',
        target: 'settings-api',
        title: 'Send from your code',
        text: 'The address of the API, its limits and a first request in your language. The key decides the environment.',
        action: { label: 'Create an API key', href: '/api-keys?create=1' },
      },
      {
        part: 'api',
        target: 'settings-smtp',
        title: 'Or send over SMTP',
        text: 'For a framework or a tool that already sends email. The password is an API key.',
      },
      {
        part: 'api',
        target: 'settings-env',
        title: 'Take the .env file',
        text: 'Every address of this environment in one file. Replace the placeholders with your own secrets and keep the file out of git.',
      },
      {
        part: 'console',
        target: 'console-request',
        title: 'Send a real request',
        text: 'Choose an endpoint, fill in its parameters and its body, and press Send. The answer has a link to its log. It asks before it sends mail or deletes.',
        action: { label: 'Open Logs', href: '/logs' },
      },
      {
        part: 'console',
        target: 'console-history',
        title: 'Go back to an earlier one',
        text: 'Your last requests are kept in this browser, without secrets. Click one to open it again.',
      },
      {
        part: 'code',
        target: 'settings-code',
        title: 'Settings as code',
        text: 'Edit the settings of this environment as JSON, check the differences and apply them. The same request works from your deploy.',
      },
      {
        part: 'code',
        target: 'settings-copy',
        title: 'Copy from another environment',
        text: 'See what is different in the other environment and bring it into the editor. The other environment does not change.',
      },
      {
        part: 'audit-log',
        target: 'audit-log',
        title: 'Who changed what',
        text: 'The audit log keeps every change. Filter by person, action or date, open the thing that changed, or export the list.',
      },
    ],
  },
];
