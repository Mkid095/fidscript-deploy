import { fingerprintZone, classifyMxAnswer } from './foreign-detector';

/**
 * The detector never invents an answer: it names the platform that stands in
 * the zone, and says "unknown" rather than guessing.
 */
describe('fingerprintZone', () => {
  const base = { platformDomain: 'fidscript.com', serverIp: '203.0.113.9' };

  it('classifies a Vercel CNAME as foreign website and names the vendor', () => {
    const out = fingerprintZone(
      [{ id: '1', type: 'CNAME', name: 'acme.com', content: 'acme.vercel.app' }],
      base,
    );
    expect(out.records[0].ownership).toBe('external');
    expect(out.records[0].vendor).toBe('vercel');
    expect(out.website).toBe('vercel');
  });

  it('recognises a Google Workspace MX as external mail', () => {
    const out = fingerprintZone(
      [{ id: '1', type: 'MX', name: 'acme.com', content: 'aspmx.l.google.com', priority: 10 }],
      base,
    );
    expect(out.records[0].vendor).toBe('google-workspace');
    expect(out.email).toBe('google-workspace');
  });

  it('detects Resend through its SPF include even though the MX looks like SES', () => {
    const out = fingerprintZone(
      [
        { id: '1', type: 'MX', name: 'acme.com', content: 'inbound-smtp.us-west-2.amazonaws.com', priority: 10 },
        { id: '2', type: 'TXT', name: 'acme.com', content: 'v=spf1 include:_spf.mx.resend.com ~all' },
      ],
      base,
    );
    expect(out.email).toBe('resend');
  });

  it('treats a record pointing at the platform host as ours', () => {
    const out = fingerprintZone(
      [{ id: '1', type: 'CNAME', name: 'acme.com', content: 'acme.apps.fidscript.com' }],
      base,
    );
    expect(out.records[0].ownership).toBe('ours');
  });

  it('marks an unrecognised target as unknown, not external', () => {
    const out = fingerprintZone(
      [{ id: '1', type: 'CNAME', name: 'acme.com', content: 'cdn.example-corp.net' }],
      base,
    );
    expect(out.records[0].ownership).toBe('unknown');
  });
});

describe('classifyMxAnswer', () => {
  it('distinguishes Resend from bare SES and names SendGrid', () => {
    expect(classifyMxAnswer(['inbound-smtp.us-west-2.amazonaws.com'])).toBe('ses');
    expect(classifyMxAnswer(['mxa.mailgun.org'])).toBe('mailgun');
    expect(classifyMxAnswer(['acme-dk.sendgrid.net'])).toBe('sendgrid');
    expect(classifyMxAnswer([])).toBe('');
  });
});
