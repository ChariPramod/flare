import type { PageTour } from '../types';

export const campaignTours: PageTour[] = [
  {
    page: 'home',
    summary: 'How your last campaign did, and what needs you today.',
    how: [
      'Read “Today” first: it lists only what needs a person.',
      'Press a number to see the emails it counts.',
      'Press New campaign when you are ready to write.',
    ],
    focus: 'home-numbers',
    steps: [
      {
        target: 'home-today',
        title: 'What needs you today',
        text: 'Campaigns that wait or go out within a day, domains that are not ready, open alerts and unread conversations. Each line opens the place where you fix it. When there is nothing to do, this part is not there.',
      },
      {
        target: 'home-numbers',
        title: 'Your sending in four numbers',
        text: 'Sent, delivered, opened and clicked, compared with the period before. Press one to see exactly those emails. Opens are an estimate, because some mail apps hide or invent them.',
      },
      {
        target: 'home-last',
        title: 'Your last campaign',
        text: 'Opens and clicks since it went out. Press a share to see the people behind it, or See report for everything else.',
      },
    ],
  },
  {
    page: 'broadcasts',
    summary: 'One email to many contacts: write it, plan it, read how it did.',
    how: [
      'Press New campaign, choose who gets it and write the email.',
      'Nothing goes out until you see the number of people and confirm.',
      'Open a sent campaign to read its report.',
    ],
    focus: 'broadcasts-list',
    steps: [
      {
        target: 'broadcasts-head',
        title: 'Write one in four steps',
        text: 'New campaign asks who gets it, what it says and when it goes. Then it checks your sender, your links and your audience. Save draft keeps your work and never sends.',
        action: { label: 'Start a campaign', href: '/broadcasts?create=1' },
      },
      {
        target: 'broadcasts-status',
        title: 'Find drafts and planned ones',
        text: 'These count your campaigns by state. A campaign under Waiting stopped by itself: open it to read why, and what makes it go on.',
      },
      {
        target: 'broadcasts-list',
        title: 'See who it went to',
        text: 'Filter by audience or by who wrote it. The address of the page keeps your filters, so you can share what you see. Tick two or more sent campaigns and press Compare to put them side by side.',
        action: { label: 'Compare campaigns', href: '/broadcasts?compare=' },
      },
    ],
    detail: [
      {
        target: 'broadcasts-results',
        title: 'The result, next to your average',
        text: 'Each share stands beside the average of your earlier campaigns. Press one to list the people behind it further down.',
      },
      {
        target: 'broadcasts-people',
        title: 'Everyone who was meant to get it',
        text: 'Choose Did not open or Not sent, search for one address, or export the list. Follow up writes a second email to only the people who did not open or click.',
      },
      {
        target: 'connections',
        title: 'What belongs to it',
        text: 'The template, the audience, the domain and every email of this campaign. The menu with three dots saves the email as a template and shows how to read the results from code.',
      },
    ],
  },
  {
    page: 'audience',
    summary: 'The people you write to, and what each of them agreed to.',
    how: [
      'Press Import contacts to add people from a file.',
      'Group them: a list is chosen by hand, a segment follows a rule.',
      'Open a person to see everything they got and did.',
    ],
    focus: 'audience-list',
    steps: [
      {
        target: 'audience-sections',
        title: 'Lists, segments and topics',
        text: 'You put people on a list. A segment fills itself with everyone who matches a rule. A topic is a subject people can leave without leaving the rest. Custom fields hold what you know about them.',
      },
      {
        target: 'audience-segments',
        title: 'Look at one group',
        text: 'Choose a segment to see only those people, or press New segment to write a rule, such as everyone on the Pro plan in Abidjan.',
      },
      {
        target: 'audience-list',
        title: 'Find people and act on them',
        text: 'Add filter narrows the list by status, list or topic. Tick people to put them on a list. With a list, segment or topic chosen, the menu starts a campaign for exactly those people.',
      },
      {
        title: 'Add people from your app',
        text: 'Send each new customer to Flare from your code. The menu with three dots has this request with your own fields filled in.',
        code: {
          language: 'bash',
          code: 'curl -X POST https://your-flare-address/contacts \\\n  -H "Authorization: Bearer $FLARE_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"email": "ada@example.com", "first_name": "Ada"}\'',
        },
      },
    ],
    detail: [
      {
        target: 'audience-details',
        title: 'Change a field in place',
        text: 'Press a value, type the new one and save. Your campaigns and segments use it at once.',
      },
      {
        target: 'audience-history',
        title: 'Everything that happened',
        text: 'Every email, click, list and automation of this person, newest first. Each line opens the email, the campaign or the run behind it.',
      },
      {
        target: 'connections',
        title: 'Where this person appears',
        text: 'Their emails, campaigns and automations. The menu with three dots shows how to update this contact from your code.',
      },
    ],
  },
  {
    page: 'templates',
    summary: 'Emails you use again: in campaigns, in automations and from code.',
    how: [
      'Create a template from a ready design, or paste your HTML.',
      'Publish it. What already uses it keeps its version.',
      'Send it from your code with one request.',
    ],
    focus: 'templates-list',
    steps: [
      {
        target: 'templates-list',
        title: 'Find a template',
        text: 'See them as pictures or as a list. A template marked as a draft has changes that are not published yet, so nobody receives them.',
      },
      {
        title: 'Write a value once, fill it in later',
        text: 'Put {{first_name}} where the name goes. Campaigns and automations fill it in from the contact. Give it a fallback for people without a name.',
      },
      {
        title: 'Publish when it is ready',
        text: 'Every publish makes a new version. An automation keeps the version you chose until you choose a newer one, so a change never surprises a running email.',
      },
    ],
    detail: [
      {
        target: 'templates-editor',
        title: 'Write and preview',
        text: 'Change the email and look at the preview with example values, or with no values to see your fallbacks. Send a test brings it to your own inbox.',
      },
      {
        target: 'templates-code',
        title: 'Send it from code',
        text: 'The values this template needs, and the request that sends it. Copy it, or press Try it to run it in the API console.',
      },
      {
        target: 'connections',
        title: 'Who uses it',
        text: 'The campaigns, automations and images connected to this template. Look here before you change or delete it.',
      },
    ],
  },
  {
    page: 'images',
    summary: 'Logos and photos with a public address that works in every email app.',
    how: [
      'Drop a picture on the page, or paste one.',
      'Open it to copy its address or a ready HTML tag.',
      'See where it is used before you delete it.',
    ],
    focus: 'images-library',
    steps: [
      {
        target: 'images-library',
        title: 'Add a picture',
        text: 'PNG, JPEG, GIF or WebP, up to 5 MB. You can choose it in the email editor right away.',
      },
      {
        target: 'images-list',
        title: 'Open one',
        text: 'Press a picture for its address, its size and an HTML tag to copy. Below that are the templates, campaigns and layouts that show it.',
      },
      {
        title: 'Replace one safely',
        text: 'An address always shows the same picture, so emails you already sent never change. Add the new picture, then choose it in the templates that showed the old one.',
      },
    ],
  },
  {
    page: 'automations',
    summary: 'Emails that go out by themselves when a contact does something.',
    how: [
      'Press Create automation and choose the event that starts it.',
      'Add emails, waits and conditions, then switch it on.',
      'Send an event and follow the run it starts.',
    ],
    focus: 'automations-list',
    steps: [
      {
        target: 'automations-list',
        title: 'What runs by itself',
        text: 'Each automation waits for one event, such as a new contact or a paid order. A paused one starts nobody.',
      },
      {
        target: 'automations-views',
        title: 'Events tell Flare what happened',
        text: 'The Events tab lists every event your automations know, what each one starts, and which runs wait for it.',
        action: { label: 'See the events', href: '/automations?view=events' },
      },
      {
        title: 'Send one from your app',
        text: 'One request, when it happens. Open an event for the exact request with its own fields.',
        code: {
          language: 'bash',
          code: 'curl -X POST https://your-flare-address/events/send \\\n  -H "Authorization: Bearer $FLARE_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"event": "order_paid", "email": "ada@example.com", "payload": {"order": "1042"}}\'',
        },
      },
      {
        target: 'automations-views',
        title: 'Try it before your app does',
        text: 'Open an event, choose a contact and press Send this event. It is a real event: every active automation that waits for it starts, and Follow the run shows each step.',
      },
    ],
    detail: [
      {
        target: 'automations-step',
        title: 'One step at a time',
        text: 'Press a step on the left to change it here. The plus between two steps adds an email, a wait or a condition. Test walks one contact through without sending.',
      },
      {
        target: 'automations-parts',
        title: 'Runs and results',
        text: 'Runs lists every contact who started, and where they are now. Results counts how many reached each step, opened and clicked.',
      },
      {
        title: 'Start it from code',
        text: 'The menu with three dots has Start from code: the exact request for the event this automation waits for, with example values.',
      },
    ],
  },
];
