import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EnvDiscoveryService } from './discovery.service';
import { MANIFEST_SOURCE } from './types';

/**
 * Discovery: what a repository declares, read the way the gate will read
 * it. The fixtures are small trees written to the machine's temp space —
 * one per case, cleaned up when the suite ends.
 */

const service = new EnvDiscoveryService();

function tree(files: Record<string, string>): string {
  const ws = mkdtempSync(join(tmpdir(), 'fidscript-env-'));
  for (const [path, content] of Object.entries(files)) {
    const full = join(ws, path);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
  }
  return ws;
}

function cleanup(ws: string): void {
  rmSync(ws, { recursive: true, force: true });
}

function find(ws: string, key: string) {
  const result = service.discover({ workspace: ws });
  return result.requirements.find((req) => req.key === key);
}

describe('env discovery', () => {
  it('reads annotated example files as words, not guesses', () => {
    const ws = tree({
      '.env.example': [
        '# @required',
        'DATABASE_URL=',
        'API_TOKEN=secret-example',
        '# @optional',
        'DEBUG=',
      ].join('\n'),
    });
    try {
      const url = find(ws, 'DATABASE_URL');
      expect(url?.required).toBe(true);
      expect(url?.classification).toBe('required');
      expect(url?.note).toMatch(/@required/);

      // A valued line is an example, not a demand.
      const token = find(ws, 'API_TOKEN');
      expect(token?.required).toBe(false);
      expect(token?.classification).toBe('optional');
      // And the value itself is not in the result.
      expect(JSON.stringify(token)).not.toContain('secret-example');

      // Annotated optional stays optional even though the value is empty.
      const debug = find(ws, 'DEBUG');
      expect(debug?.required).toBe(false);
      expect(debug?.classification).toBe('optional');
    } finally {
      cleanup(ws);
    }
  });

  it('treats an un-annotated empty value as a candidate, not a requirement', () => {
    const ws = tree({ '.env.example': 'SECRET_KEY=\n' });
    try {
      const req = find(ws, 'SECRET_KEY');
      expect(req?.classification).toBe('conditional');
      expect(req?.required).toBe(true);
      expect(req?.note).toMatch(/leaves it empty/);
    } finally {
      cleanup(ws);
    }
  });

  it('accepts the relaxed key rule the console uses', () => {
    const ws = tree({
      '.env.example': ['my_db_url=', 'API-KEY_X=', 'export CACHE_TTL=60'].join('\n'),
    });
    try {
      expect(find(ws, 'my_db_url')).toBeDefined();
      expect(find(ws, 'API-KEY_X')).toBeDefined();
      expect(find(ws, 'CACHE_TTL')).toBeDefined();
    } finally {
      cleanup(ws);
    }
  });

  it('lets an explicit word from a closer root beat an inference from the shared one', () => {
    const ws = tree({
      '.env.example': 'DATABASE_URL=', // conditional at the root
      'apps/web/.env.example': ['# @required', 'DATABASE_URL='].join('\n'),
    });
    try {
      const result = service.discover({
        workspace: ws,
        buildTarget: 'apps/web',
      });
      const url = result.requirements.find((req) => req.key === 'DATABASE_URL');
      expect(url?.required).toBe(true);
      expect(url?.classification).toBe('required');
      expect(url?.source).toContain('apps/web');
    } finally {
      cleanup(ws);
    }
  });

  it('keeps the stronger finding across roots when the closer one is merely inferred', () => {
    const ws = tree({
      '.env.example': ['# @required', 'DATABASE_URL='].join('\n'), // required at the root
      'apps/web/.env.example': 'DATABASE_URL=postgres://example', // merely valued there
    });
    try {
      const result = service.discover({
        workspace: ws,
        buildTarget: 'apps/web',
      });
      const url = result.requirements.find((req) => req.key === 'DATABASE_URL');
      // The root's explicit word still binds the service.
      expect(url?.required).toBe(true);
      expect(url?.classification).toBe('required');
    } finally {
      cleanup(ws);
    }
  });

  it('never reaches into a sibling application in a monorepo', () => {
    const ws = tree({
      '.env.example': 'PORT=3000',
      'apps/worker/.env.example': 'QUEUE_NAME=\n',
      'apps/web/.env.example': 'NEXT_PUBLIC_API_URL=\n',
    });
    try {
      const result = service.discover({
        workspace: ws,
        buildTarget: 'apps/web',
      });
      const keys = result.requirements.map((req) => req.key);
      expect(keys).toContain('PORT'); // the shared root still applies
      expect(keys).toContain('NEXT_PUBLIC_API_URL'); // its own target
      expect(keys).not.toContain('QUEUE_NAME'); // the sibling's business
    } finally {
      cleanup(ws);
    }
  });

  it('reads Dockerfile ARG and ENV as hints, defaults and all', () => {
    const ws = tree({
      Dockerfile: [
        'FROM node:20-alpine AS build',
        'ARG APP_VERSION',
        'ARG NODE_VERSION=20',
        'ENV NODE_ENV=production',
        'ENV EXTRA_KEY',
        'CMD ["node", "server.js"]',
      ].join('\n'),
    });
    try {
      const result = service.discover({ workspace: ws });
      expect(result.dockerfileFound).toBe(true);

      const version = result.requirements.find((req) => req.key === 'APP_VERSION');
      expect(version?.classification).toBe('conditional');
      expect(version?.stage).toBe('build');

      const node = result.requirements.find((req) => req.key === 'NODE_VERSION');
      expect(node?.classification).toBe('optional');
      expect(node?.default).toBe('20');

      const env = result.requirements.find((req) => req.key === 'NODE_ENV');
      expect(env?.default).toBe('production');
      expect(env?.classification).toBe('optional');
    } finally {
      cleanup(ws);
    }
  });

  it('keeps compose interpolation and container environment apart', () => {
    const ws = tree({
      'docker-compose.yml': [
        'services:',
        '  web:',
        '    image: "nginx:${NGINX_VERSION}"',
        '    environment:',
        '      - APP_MODE: production',
        '      - EXTERNAL_KEY',
        '    env_file:',
        '      - prod.env',
      ].join('\n'),
    });
    try {
      const result = service.discover({ workspace: ws });
      const keys = (k: string) =>
        result.requirements.find((req) => req.key === k);

      // Interpolation is host-side, build time.
      expect(keys('NGINX_VERSION')?.stage).toBe('build');
      expect(keys('NGINX_VERSION')?.classification).toBe('conditional');

      // A declared container value is offered, not demanded.
      expect(keys('APP_MODE')?.stage).toBe('runtime');
      expect(keys('APP_MODE')?.classification).toBe('optional');
      // And the value is not carried.
      expect(JSON.stringify(keys('APP_MODE'))).not.toContain('production');

      // A bare pass-through is a host requirement, at runtime.
      expect(keys('EXTERNAL_KEY')?.stage).toBe('runtime');
      expect(keys('EXTERNAL_KEY')?.classification).toBe('conditional');

      // A missing env_file is reported by name.
      expect(result.missingEnvFiles).toContain('prod.env');
    } finally {
      cleanup(ws);
    }
  });

  it('accepts interpolation defaults and error forms', () => {
    const ws = tree({
      'compose.yml': 'services:\n  web:\n    image: "a:${A:-x}:${B:?need b}"\n',
    });
    try {
      const result = service.discover({ workspace: ws });
      expect(result.requirements.find((req) => req.key === 'A')?.classification).toBe(
        'optional',
      );
      expect(result.requirements.find((req) => req.key === 'B')?.classification).toBe(
        'conditional',
      );
    } finally {
      cleanup(ws);
    }
  });

  it('lets the manifest win, even against an annotated file', () => {
    const ws = tree({
      '.env.example': ['# @required', 'DATABASE_URL='].join('\n'),
    });
    try {
      const result = service.discover({
        workspace: ws,
        manifest: [
          {
            key: 'DATABASE_URL',
            required: false,
            stage: 'runtime',
            visibility: 'private',
            source: MANIFEST_SOURCE,
            classification: 'optional',
            note: 'the operator said it is optional',
          },
        ],
      });
      const url = result.requirements.find((req) => req.key === 'DATABASE_URL');
      expect(url?.required).toBe(false);
      expect(url?.source).toBe(MANIFEST_SOURCE);
      expect(url?.note).toMatch(/operator/);
    } finally {
      cleanup(ws);
    }
  });

  it('classifies public bundler variables as exposure, not requirement', () => {
    const ws = tree({
      '.env.example': ['NEXT_PUBLIC_API_URL=', 'NEXT_PUBLIC_GA_ID=UA-123'].join('\n'),
    });
    try {
      const result = service.discover({
        workspace: ws,
        framework: 'next',
      });
      const url = result.requirements.find((req) => req.key === 'NEXT_PUBLIC_API_URL');
      expect(url?.visibility).toBe('public');
      expect(url?.stage).toBe('build');
      expect(url?.required).toBe(false);
      expect(url?.classification).toBe('optional');
      expect(JSON.stringify(url)).not.toContain('UA-123');
    } finally {
      cleanup(ws);
    }
  });

  it('softens a PORT declaration for a known server framework', () => {
    const ws = tree({
      '.env.example': 'PORT=',
      'package.json': JSON.stringify({
        name: 'api',
        scripts: { start: 'node server.js' },
      }),
    });
    try {
      const result = service.discover({ workspace: ws, framework: 'node' });
      const port = result.requirements.find((req) => req.key === 'PORT');
      expect(port?.required).toBe(false);
      expect(port?.stage).toBe('runtime');
      expect(port?.note).toMatch(/default port/);
    } finally {
      cleanup(ws);
    }
  });

  it('finds nothing in a repository that declares nothing', () => {
    const ws = tree({ 'package.json': JSON.stringify({ name: 'site' }) });
    try {
      const result = service.discover({ workspace: ws });
      expect(result.requirements).toHaveLength(0);
      expect(result.dockerfileFound).toBe(false);
    } finally {
      cleanup(ws);
    }
  });
});
