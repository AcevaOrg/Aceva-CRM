import { escapeHtml } from '../tasks/rules/auto-mail';

/**
 * The email a new person gets when their account is made. Pure: no Nest, no database, no sending.
 *
 * It carries no password. It carries a one-time link with which the person chooses their own. It also reads like what it is
 * (a company message with a logo, a name and a way to answer): a bare text with a password and a sign-in address is what
 * spam filters expect from a phishing message.
 */

const COMPANY_NAME = 'Aceva Technology';
const COMPANY_SITE = 'https://acevatech.com';

export interface WelcomeEmailInput {
  name: string;
  empId: string;
  /** The one-time "set your password" link. */
  link: string;
  /** Where the Aceva system lives (APP_URL). The logo is loaded from there. */
  appUrl: string;
  /** How long the link works. */
  validDays: number;
}

export function welcomeEmail({ name, empId, link, appUrl, validDays }: WelcomeEmailInput): { subject: string; text: string; html: string } {
  const base = appUrl.replace(/\/+$/, '');
  const signIn = `${base}/login`;
  const forgot = `${base}/forgot-password`;

  const text = [
    `Hello ${name},`,
    `Welcome to ${COMPANY_NAME}. Your Aceva work account is ready.`,
    `Your Emp-ID: ${empId}`,
    `Set your password here:\n${link}`,
    `The link works once and is valid for ${validDays} days. If it has expired, ask for a new one here:\n${forgot}`,
    `After that, sign in with your Emp-ID and your new password:\n${signIn}`,
    'Questions? Just reply to this email.',
    `${COMPANY_NAME}\n${COMPANY_SITE}\nYou got this email because an Aceva account was made for you.`,
  ].join('\n\n');

  const h = escapeHtml;
  const html = `<!doctype html>
<html lang="en">
<body style="margin:0;padding:0;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;color:#1f2933;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;">
<tr><td align="center" style="background:#0a0a0a;padding:16px;">
<img src="${h(`${base}/brand/aceva-mark.png`)}" width="80" height="80" alt="${COMPANY_NAME}" style="display:block;border:0;color:#ffffff;">
</td></tr>
<tr><td style="padding:28px;font-size:15px;line-height:1.6;">
<p style="margin:0 0 14px;">Hello ${h(name)},</p>
<p style="margin:0 0 14px;">Welcome to ${COMPANY_NAME}. Your Aceva work account is ready.</p>
<p style="margin:0 0 22px;">Your Emp-ID: <strong>${h(empId)}</strong></p>
<p style="margin:0 0 22px;"><a href="${h(link)}" style="display:inline-block;background:#1e4a9e;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 24px;border-radius:6px;">Set your password</a></p>
<p style="margin:0 0 14px;font-size:13px;color:#52606d;">The link works once and is valid for ${validDays} days. If it has expired, <a href="${h(forgot)}" style="color:#1e4a9e;">ask for a new one</a>.</p>
<p style="margin:0 0 14px;">After that, sign in with your Emp-ID and your new password at <a href="${h(signIn)}" style="color:#1e4a9e;">${h(signIn)}</a>.</p>
<p style="margin:0;">Questions? Just reply to this email.</p>
</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #e4e7eb;font-size:12px;line-height:1.5;color:#7b8794;">
${COMPANY_NAME} &middot; <a href="${COMPANY_SITE}" style="color:#7b8794;">acevatech.com</a><br>
You got this email because an Aceva account was made for you.
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  return { subject: 'Your Aceva work account is ready', text, html };
}
