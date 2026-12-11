import { describe, expect, it } from 'vitest';
import { welcomeEmail } from './welcome-email';

const input = {
  name: 'Sara Ahmed',
  empId: 'ACV-0007',
  link: 'https://flow.acevatech.com/reset-password?token=abc123&welcome=1',
  appUrl: 'https://flow.acevatech.com',
  validDays: 7,
};

describe('the welcome email', () => {
  it('has a clear subject, the Emp-ID, the set-password link and how long it works', () => {
    const mail = welcomeEmail(input);
    expect(mail.subject).toBe('Your Aceva work account is ready');
    expect(mail.text).toContain('Hello Sara Ahmed,');
    expect(mail.text).toContain('ACV-0007');
    expect(mail.text).toContain(input.link);
    expect(mail.text).toContain('valid for 7 days');
    expect(mail.text).toContain('https://flow.acevatech.com/login');
  });

  it('has a designed version that says the same, with the logo, the company and a way to answer', () => {
    const { html } = welcomeEmail(input);
    expect(html).toContain('ACV-0007');
    expect(html).toContain('href="https://flow.acevatech.com/reset-password?token=abc123&amp;welcome=1"');
    expect(html).toContain('src="https://flow.acevatech.com/brand/aceva-mark.png"');
    expect(html).toContain('Aceva Technology');
    expect(html).toContain('https://acevatech.com');
    expect(html).toContain('reply to this email');
  });

  it('carries no password', () => {
    const mail = welcomeEmail(input);
    expect(`${mail.subject}\n${mail.text}\n${mail.html}`).not.toMatch(/temporary password|^password:/im);
  });

  it('cannot be changed by what is typed as a name', () => {
    const { html } = welcomeEmail({ ...input, name: '<a href="https://evil.example">Click</a>' });
    expect(html).not.toContain('<a href="https://evil.example">');
    expect(html).toContain('&lt;a href=&quot;https://evil.example&quot;&gt;');
  });

  it('copes with an address that ends in a slash', () => {
    const mail = welcomeEmail({ ...input, appUrl: 'https://flow.acevatech.com/' });
    expect(mail.text).toContain('https://flow.acevatech.com/login');
    expect(mail.text).not.toContain('.com//');
    expect(mail.html).toContain('src="https://flow.acevatech.com/brand/aceva-mark.png"');
  });
});
