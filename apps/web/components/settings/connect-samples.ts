import type { SmtpFacts } from './use-settings';

export type Sample = { name: string; language: string; code: string };
type Letter = { from: string; to: string };

const subject = 'First email over SMTP';
const text = 'It works.';

export function smtpSamples(
  { host, port, tls, username }: SmtpFacts,
  { from, to }: Letter,
): [Sample, ...Sample[]] {
  const implicit = tls === 'implicit';
  const upgraded = tls === 'starttls';
  return [
    {
      name: 'Node',
      language: 'ts',
      code: `// Before: npm install nodemailer
import nodemailer from 'nodemailer';

const mailer = nodemailer.createTransport({
  host: '${host}',
  port: ${port},
  secure: ${implicit},${upgraded ? '\n  requireTLS: true,' : ''}
  auth: { user: '${username}', pass: process.env.FLARE_API_KEY },
});

const sent = await mailer.sendMail({
  from: '${from}',
  to: '${to}',
  subject: '${subject}',
  text: '${text}',
});
console.log(sent.response);`,
    },
    {
      name: 'Python',
      language: 'python',
      code: `import os, smtplib
from email.message import EmailMessage

email = EmailMessage()
email["From"] = "${from}"
email["To"] = "${to}"
email["Subject"] = "${subject}"
email.set_content("${text}")

with smtplib.${implicit ? 'SMTP_SSL' : 'SMTP'}("${host}", ${port}) as mailer:${
        upgraded ? '\n    mailer.starttls()' : ''
      }
    mailer.login("${username}", os.environ["FLARE_API_KEY"])
    mailer.send_message(email)`,
    },
    {
      name: 'Django',
      language: 'python',
      code: `# settings.py
import os

EMAIL_BACKEND = "django.core.mail.backends.smtp.EmailBackend"
EMAIL_HOST = "${host}"
EMAIL_PORT = ${port}
EMAIL_HOST_USER = "${username}"
EMAIL_HOST_PASSWORD = os.environ["FLARE_API_KEY"]${
        implicit ? '\nEMAIL_USE_SSL = True' : upgraded ? '\nEMAIL_USE_TLS = True' : ''
      }
DEFAULT_FROM_EMAIL = "${from}"

# anywhere in your code
from django.core.mail import send_mail

send_mail("${subject}", "${text}", None, ["${to}"])`,
    },
    {
      name: 'Rails',
      language: 'ruby',
      code: `# config/environments/production.rb
config.action_mailer.delivery_method = :smtp
config.action_mailer.smtp_settings = {
  address: "${host}",
  port: ${port},
  user_name: "${username}",
  password: ENV["FLARE_API_KEY"],
  authentication: :plain,${
    implicit ? '\n  tls: true,' : upgraded ? '\n  enable_starttls: true,' : ''
  }
}`,
    },
    {
      name: 'cURL',
      language: 'bash',
      code: `curl --url "${implicit ? 'smtps' : 'smtp'}://${host}:${port}" ${upgraded ? '--ssl-reqd ' : ''}\\
  --user "${username}:$FLARE_API_KEY" \\
  --mail-from "${from}" \\
  --mail-rcpt "${to}" \\
  --upload-file - <<'EMAIL'
From: ${from}
To: ${to}
Subject: ${subject}

${text}
EMAIL`,
    },
  ];
}

export const keyPlaceholder = 'paste-an-api-key-here';
export const secretPlaceholder = 'paste-the-signing-secret-of-your-webhook-here';

export function envFile({
  environment,
  address,
  smtp,
  from,
}: {
  environment: { id: string; name: string };
  address: string;
  smtp: SmtpFacts | null | undefined;
  from: string;
}) {
  return [
    `# Flare, ${environment.name}`,
    `FLARE_API_URL=${address}`,
    `FLARE_API_KEY=${keyPlaceholder}`,
    `FLARE_ENVIRONMENT_ID=${environment.id}`,
    `FLARE_WEBHOOK_SECRET=${secretPlaceholder}`,
    ...(smtp
      ? [
          '',
          '# SMTP, for tools that do not speak HTTP. The password is an API key.',
          `SMTP_HOST=${smtp.host}`,
          `SMTP_PORT=${smtp.port}`,
          `SMTP_SECURE=${smtp.tls === 'implicit'}`,
          `SMTP_USERNAME=${smtp.username}`,
          `SMTP_PASSWORD=${keyPlaceholder}`,
        ]
      : []),
    '',
    `MAIL_FROM=${JSON.stringify(from)}`,
    '',
  ].join('\n');
}
