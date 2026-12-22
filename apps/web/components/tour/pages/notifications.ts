import type { PageTour } from '../types';

export const notificationTours: PageTour[] = [
  {
    page: 'workflows',
    summary: 'One event in your product becomes messages on the right channels.',
    how: [
      'Create a workflow, from an example or from nothing.',
      'Trigger it from your code with one request.',
      'Come back here to see how often it ran and what failed.',
    ],
    focus: 'workflows-list',
    steps: [
      {
        title: 'An event, then steps',
        text: 'Your product says what happened, such as “order shipped”. The workflow decides what goes out: a note in the app, an email, a text, a wait, a digest. You change the messages here, without touching your code.',
        action: { label: 'Create a workflow', href: '/workflows?create=1' },
      },
      {
        target: 'workflows-list',
        title: 'What is ready, and what is not',
        text: 'Each row shows its channels and whether it is on. “No SMS provider” means the text step would fail: press it to connect one.',
      },
      {
        title: 'Start it from your code',
        text: 'One request names the workflow, the person and the values its messages use. Open a workflow and press Trigger for this request with your own fields filled in.',
        code: {
          language: 'cURL',
          code: `curl -X POST "$FLARE_URL/v1/events/trigger" \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "name": "order-shipped",
    "to": "user_1001",
    "payload": { "order": "A-1042" }
  }'`,
        },
      },
    ],
    detail: [
      {
        target: 'workflows-start',
        title: 'It starts with your app',
        text: 'Every run begins with a trigger from your code. Press Get the code for the request in your language, with the fields of this workflow already in it.',
      },
      {
        target: 'workflows-step',
        title: 'One step at a time',
        text: 'Press a step to write its message, set a condition or choose what happens when it fails. Write {{payload.name}} where a value from your trigger belongs.',
      },
      {
        target: 'workflows-trigger',
        title: 'What your code must send',
        text: 'Trigger lists what still stops this workflow, with a link to the place where you fix it. Below are the payload fields it needs, as a schema you can copy, and everything the workflow uses.',
      },
      {
        target: 'workflows-runs',
        title: 'What happened to each person',
        text: 'Every run, one for each person. Open a failed one to read why, fix it and retry from the step that failed.',
      },
    ],
  },
  {
    page: 'subscribers',
    summary: 'The people your workflows write to, by the ID your product knows them by.',
    how: [
      'You do not have to add anyone: a trigger adds a new person by itself.',
      'Search by name, ID, email address or phone number.',
      'Open a person to see what they got and what they turned off.',
    ],
    focus: 'subscribers-list',
    steps: [
      {
        target: 'subscribers-list',
        title: 'Find a person',
        text: 'Filter by topic or by a channel people turned off. Tick several people to add them to a topic at once.',
      },
      {
        target: 'subscribers-head',
        title: 'Bring the people you have',
        text: 'Add many takes a list with IDs, names, addresses and languages. The form shows the same thing as an API request, so your product can keep them up to date.',
      },
      {
        target: 'subscribers-list',
        title: 'The language decides the words',
        text: 'A person with the language fr_FR gets the French texts of a workflow. Without a language, or when a text is missing, they get English.',
        action: { label: 'Open translations', href: '/translations' },
      },
    ],
    detail: [
      {
        target: 'subscribers-runs',
        title: 'What this person got',
        text: 'Every workflow that ran for them, newest first. Open one when somebody asks “why did I not get this?”.',
      },
      {
        target: 'subscribers-inbox',
        title: 'Their inbox, as they see it',
        text: 'The messages in the inbox inside your product. What you read or archive here changes it for them too.',
      },
      {
        target: 'subscribers-preferences',
        title: 'What they turned off',
        text: 'One switch for each channel, for all workflows or for one. A workflow marked critical is always sent. The API request behind a switch is one press away.',
      },
      {
        target: 'connections',
        title: 'What belongs to them',
        text: 'The emails they got, their runs and the workflows that wrote to them. Press Send a workflow at the top to write to only this person.',
      },
    ],
  },
  {
    page: 'topics',
    summary: 'A group of people you reach with one trigger.',
    how: [
      'Create a topic, such as “Project Apollo”.',
      'Add the people who follow it, here or from your code.',
      'Trigger a workflow for the topic: everyone in it gets one run.',
    ],
    focus: 'topics-list',
    steps: [
      {
        target: 'topics-list',
        title: 'Your groups',
        text: 'The name is for you. The key is what your code uses, and it never changes. The number says how many people one trigger reaches.',
      },
      {
        title: 'Reach all of them at once',
        text: 'Give the topic where you would give a person. Open a topic to send to it from here, or to copy this request with its own key.',
        code: {
          language: 'JSON',
          code: `{
  "name": "release-notes",
  "to": [{ "type": "Topic", "topicKey": "project-apollo" }]
}`,
        },
      },
      {
        title: 'Add many people',
        text: 'Open a topic and press Add people to paste up to 1,000 IDs. Or tick people on the Subscribers page and choose Add to a topic.',
        action: { label: 'Choose people', href: '/subscribers' },
      },
    ],
    detail: [
      {
        target: 'topics-people',
        title: 'Who is in it',
        text: 'Tick people to take them out, or press Add people. A person can be in many topics.',
      },
      {
        target: 'topics-send',
        title: 'Send to everyone here',
        text: 'Choose a workflow and send it to the whole topic, or copy the request for your code. The number of people is shown before you send.',
      },
      {
        target: 'connections',
        title: 'Where this topic is used',
        text: 'The people in it and what else belongs to it. Deleting a topic keeps the people; a trigger for its key then reaches nobody.',
      },
    ],
  },
  {
    page: 'activity',
    summary: 'Every trigger and every run, and why somebody did not get a message.',
    how: [
      'Someone missed a message? Choose the person and look at the last run.',
      'Open a run to see each step with its result.',
      'Fix the cause, then run it again.',
    ],
    focus: 'activity-list',
    steps: [
      {
        target: 'activity-view',
        title: 'Three ways to look',
        text: 'Triggers are the requests from your product. People shows one run for each person. Events is everything else that happened here, and who did it.',
      },
      {
        target: 'activity-list',
        title: 'Narrow it down',
        text: 'Choose a workflow, a person, a status or a channel, or paste a transaction ID from your logs. The address of the page keeps your choice, so you can send it to a colleague.',
      },
      {
        title: 'Start with what failed',
        text: 'These are the runs that stopped before the end. Each one says which step failed and what to do about it.',
        action: { label: 'Show failed runs', href: '/activity?view=people&status=failed' },
      },
    ],
    detail: [
      {
        target: 'activity-run',
        title: 'Step by step',
        text: 'What each step did, when, and what the provider answered. An email links to its own page, with its delivery.',
      },
      {
        target: 'activity-details',
        title: 'Where it came from',
        text: 'The workflow, the transaction ID and the payload your code sent. Search your own logs for the transaction ID to find the line that started it.',
      },
      {
        title: 'Try it again',
        text: 'Retry goes on from the step that failed. Run again starts from the beginning with the same payload, so everyone in it gets the messages a second time.',
      },
    ],
  },
  {
    page: 'integrations',
    summary: 'The providers that carry your messages, one or more for each channel.',
    how: [
      'Connect one provider for each channel you use.',
      'Send a test to yourself before you trust it.',
      'Open a provider to see which workflows need it.',
    ],
    focus: 'integrations-connected',
    steps: [
      {
        target: 'integrations-connected',
        title: 'What you have',
        text: 'Open one to see the workflows that depend on it, what stops when you switch it off, and its last results. Flare never shows a key again after you enter it.',
      },
      {
        title: 'Which one is used',
        text: 'With two providers on a channel, Flare takes the primary one, then the lowest order whose condition is true. When that provider refuses a message the step fails; it does not try the next one.',
      },
      {
        target: 'integrations-providers',
        title: 'Connect another',
        text: 'Email can go through Flare itself. For text, push and chat you bring an account with a provider. The in-app inbox needs none.',
      },
    ],
  },
  {
    page: 'layouts',
    summary: 'One header and footer around all your workflow emails.',
    how: [
      'Write the frame once, with {{{body}}} where the message goes.',
      'Choose it in the email steps of your workflows.',
      'Saving makes a new version; your workflows move when you say so.',
    ],
    focus: 'layouts-list',
    steps: [
      {
        target: 'layouts-list',
        title: 'Your frames',
        text: 'Most products need one, some need a second for receipts. Open a layout to change it and to see which workflows use it.',
      },
      {
        title: 'Changes do not surprise anyone',
        text: 'A workflow keeps the version it was saved with. After you change a layout you see who still uses the old one, and move them together or one by one.',
      },
      {
        title: 'The frame can speak every language',
        text: 'Switch on Enable layout translations and write {{t.address}} in the frame too. Its words then come from the translations of each workflow.',
        action: { label: 'Open translations', href: '/translations' },
      },
    ],
    detail: [
      {
        target: 'layouts-code',
        title: 'The frame',
        text: 'Plain HTML. {{{body}}} is where the message of the workflow goes, and it is the only part you cannot leave out.',
      },
      {
        target: 'layouts-preview',
        title: 'With a real message',
        text: 'Choose a workflow and a language to see its email inside this frame while you type. Nothing is sent.',
      },
      {
        target: 'layouts-used',
        title: 'Who uses it',
        text: 'Every workflow with the version it keeps. Move all brings them to the newest version, after you see their names.',
      },
    ],
  },
  {
    page: 'translations',
    summary: 'The words of your workflows, in every language you send.',
    how: [
      'Write {{t.greeting}} in a message instead of the words.',
      'Write the English text, then add a language.',
      'Each person gets the texts of the language on their profile.',
    ],
    focus: 'translations-list',
    steps: [
      {
        target: 'translations-missing',
        title: 'What is missing',
        text: 'Every text without a translation, for each language. Press one to open only those texts. Until you write them, people get the English text.',
      },
      {
        target: 'translations-list',
        title: 'One set of texts for each workflow',
        text: 'Press a language to edit it. Under each key you see the step that uses it, and Preview shows the messages in that language.',
      },
      {
        title: 'Send it to a translator',
        text: 'Export a language as a JSON file, let someone fill it in and import it again. You see every change before you save. Your code can do the same with one request when you deploy.',
      },
    ],
  },
];
