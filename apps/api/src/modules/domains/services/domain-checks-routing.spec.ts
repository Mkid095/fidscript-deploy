import { DomainChecksService } from './domain-checks.service';
import axios from 'axios';

jest.mock('axios');
const mockedAxios = axios.get as unknown as jest.Mock;

/**
 * The routing truth.
 *
 * The 2026-12-14 incident this check exists for: a failed deployment left
 * soostori.co.ke's router unpublished, the edge answered the customer's
 * hostname with Traefik's default 404 for hours, and the check reported
 * "routed" the whole time — because it accepted ANY status under 500,
 * and the platform's own no-match 404 is a 404. The two kinds of 404 are
 * told apart by signature, and 5xx never counts as routing.
 */
describe('the routing check tells the edge apart from the app', () => {
  const service = new DomainChecksService({} as never);

  const respond = (response: { status: number; data?: unknown; headers?: Record<string, unknown> }) =>
    mockedAxios.mockResolvedValueOnce(response);

  const reject = (error: unknown) => mockedAxios.mockRejectedValueOnce(error);

  const edge404 = {
    status: 404,
    data: '404 page not found',
    headers: { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff' },
  };

  it('passes when the app answers the customer host', async () => {
    respond({ status: 200, data: '<html>soostori</html>', headers: {} });
    await expect(service.checkHttpRouting({ domain: 'soostori.co.ke' })).resolves.toBe(true);
  });

  it('passes a redirect to the app', async () => {
    respond({ status: 308, data: '', headers: { location: 'https://soostori.co.ke/' } });
    await expect(service.checkHttpRouting({ domain: 'soostori.co.ke' })).resolves.toBe(true);
  });

  it('passes the app\'s OWN 404 — the request reached an app that answered it', async () => {
    respond({
      status: 404,
      data: '<!DOCTYPE html><html>404</html>',
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
    await expect(service.checkHttpRouting({ domain: 'soostori.co.ke' })).resolves.toBe(true);
  });

  it('fails the edge\'s default 404 — no router matched the host', async () => {
    respond(edge404);
    await expect(service.checkHttpRouting({ domain: 'soostori.co.ke' })).resolves.toBe(false);
  });

  it('fails a 5xx — the router points at a service that is not answering', async () => {
    respond({ status: 502, data: '502 bad gateway', headers: {} });
    await expect(service.checkHttpRouting({ domain: 'soostori.co.ke' })).resolves.toBe(false);
  });

  it('counts a TLS handshake failure as routed — the edge answered; the SSL check owns the verdict', async () => {
    reject(Object.assign(new Error('self signed certificate'), { code: 'selfSignedCert' }));
    await expect(service.checkHttpRouting({ domain: 'soostori.co.ke' })).resolves.toBe(true);
  });

  it('fails a name that does not resolve', async () => {
    reject(Object.assign(new Error('getaddrinfo ENOTFOUND soostori.co.ke'), { code: 'ENOTFOUND' }));
    await expect(service.checkHttpRouting({ domain: 'soostori.co.ke' })).resolves.toBe(false);
  });
});
