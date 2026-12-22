import { problems } from '../../email-filter';
import type { PageTour } from '../types';

export const emailTours: PageTour[] = [
  {
    page: 'emails',
    summary: 'Every email this environment sent, and where each one is now.',
    how: [
      'Press Problems to see only what went wrong.',
      'Search by subject, address or email ID.',
      'Open an email to read its history, or to send it again.',
    ],
    focus: 'emails-list',
    steps: [
      {
        target: 'emails-head',
        title: 'Write one by hand',
        text: 'Send email opens a full message: people, text, HTML, files, tags and a time to send. Show as code turns what you wrote into a request for your application.',
      },
      {
        target: 'emails-quick',
        title: 'Start with the problems',
        text: 'One press shows the emails that bounced, failed, were blocked or marked as spam. On hold are emails that wait for something you can fix.',
        action: { label: 'See the problems', href: `/emails?status=${problems}` },
      },
      {
        target: 'emails-list',
        title: 'Find one email',
        text: 'Search, or filter by domain, API key, tag or mailbox provider. The address of the page changes with you, so you can send a colleague exactly what you see.',
      },
    ],
    detail: [
      {
        target: 'emails-timeline',
        title: 'What happened, step by step',
        text: 'Every try, with the answer of the recipient’s mail server in its own words. This is the proof to send to someone who says the email never came.',
      },
      {
        target: 'emails-recipients',
        title: 'Who got it',
        text: 'Each recipient has a status of their own. Press an address to see everything you sent to that person.',
      },
      {
        target: 'connections',
        title: 'Where it came from',
        text: 'The API key, request, template or campaign that made this email, and the webhooks that heard about it. Each one is a link.',
      },
      {
        target: 'emails-actions',
        title: 'Use it again',
        text: 'Send again, change it first, or copy it as code. The arrows go to the next and the previous email of the list you came from.',
      },
    ],
  },
  {
    page: 'domains',
    summary: 'The domains you send from, and whether they are ready.',
    how: [
      'Press Add domain and copy its DNS records.',
      'Not your DNS? Send the records to the person who manages it.',
      'Look at Health once a week.',
    ],
    focus: 'domains-list',
    steps: [
      {
        target: 'domains-head',
        title: 'Add the domain you send from',
        text: 'Use a part of your own domain, such as mail.example.com. Then a problem with one kind of email does not touch the email of your company.',
      },
      {
        target: 'domains-list',
        title: 'Ready or not',
        text: 'Status says if the DNS records are right. Last 30 days says how much you sent, and Health says how mailbox providers will see you.',
      },
      {
        target: 'domains-list',
        title: 'Open a domain for the rest',
        text: 'Its DNS records, a test email, its health, and the DMARC policy that stops other people from writing in your name.',
      },
    ],
    detail: [
      {
        target: 'domains-records',
        title: 'Publish these records',
        text: 'They prove that Flare may send for you. Copy them one by one, take them as a file, or share them with the person who manages your DNS. Flare checks them on its own.',
      },
      {
        target: 'domains-actions',
        title: 'Then try it',
        text: 'Verify DNS records checks now instead of later. Once the domain is verified, Send a test email writes to your own address, so you see what your customers see.',
      },
      {
        target: 'domains-health',
        title: 'Keep it healthy',
        text: 'Bounces and spam reports of the last 30 days. When a number is too high, the reason and the next step are written below it.',
      },
      {
        target: 'domains-dmarc',
        title: 'Refuse fakes, one step at a time',
        text: 'DMARC tells mailbox providers what to do with email that only pretends to come from you. Begin by watching. Move up when all your own email passes.',
      },
      {
        target: 'domains-settings',
        title: 'Change settings with care',
        text: 'Tracking, encryption and receiving are here. Any change sets the domain back to pending until its DNS records are checked again.',
      },
    ],
  },
  {
    page: 'inboxes',
    summary: 'Shared addresses, such as support@, that your team answers together.',
    how: [
      'Press New inbox and choose an address.',
      'Open a conversation and press R to answer.',
      'Assign it to someone, so nobody answers twice.',
    ],
    focus: 'inboxes-table',
    steps: [
      {
        target: 'inboxes-head',
        title: 'Make an address for your team',
        text: 'New inbox makes one on a domain that receives email. You can also keep a mailbox you already have, and forward it here.',
      },
      {
        target: 'inboxes-table',
        title: 'What waits for an answer',
        text: 'Every inbox with its unread conversations and its last email. Open one to read and answer.',
      },
      {
        target: 'inboxes-table',
        title: 'Try it without a customer',
        text: 'Inside an inbox, the menu has Simulate an email. It arrives like a real one: a conversation opens and your webhooks hear about it.',
      },
    ],
    detail: [
      {
        target: 'inboxes-list',
        title: 'Conversations, not single emails',
        text: 'Each question and its answers stay together. Search, or filter by person, label or unread. J and K move down and up.',
      },
      {
        target: 'inboxes-conversation',
        title: 'Read, answer, close',
        text: 'Under the subject you see who is writing: their contact, their other conversations and what you sent them. R answers, E archives.',
      },
      {
        target: 'inboxes-folders',
        title: 'Where things go',
        text: 'Drafts, Sent, Archive, Spam and Trash work like in any mailbox. An archived conversation comes back when the person writes again.',
      },
      {
        target: 'inboxes-actions',
        title: 'Let an assistant help',
        text: 'Assistant lets a program of yours read this inbox and write answers. You decide if a person approves them first. The menu also shows what the inbox is connected to.',
      },
    ],
  },
  {
    page: 'suppressions',
    summary: 'Addresses Flare never sends to, so that your domain stays trusted.',
    how: [
      'Press an address to read why it is blocked.',
      'Import the list of the service you used before.',
      'Remove an address only when the person asks for it.',
    ],
    focus: 'suppressions-list',
    steps: [
      {
        target: 'suppressions-list',
        title: 'Why an address is blocked',
        text: 'It does not exist, or the person marked your email as spam. Open a row to see the email that caused it, and what happens if you remove it.',
      },
      {
        target: 'suppressions-reasons',
        title: 'One reason at a time',
        text: 'Many bounces at once often mean an old list. Many spam reports mean that people did not expect your email.',
      },
      {
        target: 'suppressions-head',
        title: 'Bring your own list',
        text: 'Coming from another service? Import its blocked addresses before your first email. Your code can read and change this list too.',
      },
    ],
  },
  {
    page: 'test-inbox',
    summary: 'Emails kept here while you test. None of them reaches a real person.',
    how: [
      'Send a test email and open it here.',
      'Copy a sign-in code or a link with one press.',
      'Use a practice address to see a bounce or a spam report.',
    ],
    focus: 'test-inbox-list',
    steps: [
      {
        target: 'test-inbox-mode',
        title: 'Real email, or kept here?',
        text: 'Each environment is in one of two modes. In capture mode every email stops here. In live mode only email to the practice addresses does.',
        action: { label: 'Open the delivery mode', href: '/settings/sending' },
      },
      {
        target: 'test-inbox-list',
        title: 'What your application sent',
        text: 'Open an email to see it as your customer would. The codes and links in it are taken out for you, ready to copy.',
      },
      {
        target: 'test-inbox-addresses',
        title: 'Practice the bad days',
        text: 'Send to one of these addresses and it bounces, comes late or is marked as spam. Your webhooks hear about it like for a real email.',
      },
      {
        target: 'test-inbox-head',
        title: 'Put it in your own tests',
        text: 'Use it in a test, in the menu, gives you code that waits for an email from your application, checks it and reads the code inside.',
      },
    ],
    detail: [
      {
        target: 'test-inbox-codes',
        title: 'Codes and links, taken out',
        text: 'No need to look through the email. Copy the sign-in code or open the link, and go on with your test.',
      },
      {
        target: 'test-inbox-content',
        title: 'Every version of it',
        text: 'The preview, the plain text for people who read without pictures, the HTML and the headers.',
      },
      {
        target: 'test-inbox-actions',
        title: 'Wait for it in a test',
        text: 'Copies code that waits for exactly this email, by address and subject. See the full timeline opens it among your sent emails.',
      },
    ],
  },
  {
    page: 'inbound',
    summary: 'Email that arrived at your domains, and what Flare did with it.',
    how: [
      'Press Simulate email to receive one now.',
      'Open a message to see its rule, conversation and webhook.',
      'Add a forwarding rule to send mail on.',
    ],
    focus: 'inbound-list',
    steps: [
      {
        target: 'inbound-head',
        title: 'Receive your first email',
        text: 'Simulate email needs no DNS and no second mailbox. The message goes the same way as a real one, except that it is not forwarded.',
      },
      {
        target: 'inbound-list',
        title: 'Everything that came in',
        text: 'Search by sender, address or subject. Open a message to read it, answer it or download its files.',
      },
      {
        target: 'inbound-rules',
        title: 'Decide where it goes next',
        text: 'A rule sends mail for an address, or for a pattern such as orders-*, to other people or to a webhook. Test rule tells you if it would run, and sends nothing.',
      },
    ],
    detail: [
      {
        target: 'inbound-content',
        title: 'The message itself',
        text: 'Its text, HTML and headers. Attempts shows what went wrong when a message cannot be read.',
      },
      {
        target: 'connections',
        title: 'Where it went',
        text: 'The rule that ran, the conversation it opened, and each webhook that was told. Press one to read what your server answered.',
      },
      {
        target: 'inbound-actions',
        title: 'Try your code again',
        text: 'Receive it again, in the menu, sends the same message through your rules and webhooks once more. You can change it first.',
      },
    ],
  },
];
