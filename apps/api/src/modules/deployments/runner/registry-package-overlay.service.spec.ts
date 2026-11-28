import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { RegistryPackageOverlayService } from './registry-package-overlay.service';

/**
 * The registry overlay, against a real manifest on disk.
 *
 * The rules that keep it safe: a choice is merged only into the build's
 * own manifest, a declaration that satisfies the project's range is never
 * rewritten, a major-version crossing is never done on the project's
 * behalf, and the rest of the manifest — the whole of it except the
 * merged keys — comes back exactly as it went in.
 */

function makeService(rows: any[]) {
  const prisma: any = {
    projectPackageAssignment: {
      findMany: jest.fn(async () => rows),
      updateMany: jest.fn(async () => ({ count: rows.length })),
    },
  };
  return { service: new RegistryPackageOverlayService(prisma), prisma };
}

function workspace(manifest: Record<string, unknown> | null) {
  const ws = mkdtempSync(join(tmpdir(), 'fidscript-overlay-'));
  if (manifest !== null) {
    writeFileSync(join(ws, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return ws;
}

describe('RegistryPackageOverlayService', () => {
  let ws: string;
  afterEach(() => rmSync(ws, { recursive: true, force: true }));

  it('adds a chosen package the repository does not declare', async () => {
    ws = workspace({ name: 'app', dependencies: { react: '^18.0.0' } });
    const { service } = makeService([
      { packageName: '@soostori/payments', desiredVersionRange: null, latestVersion: '0.1.3' },
    ]);
    const result = await service.apply({ projectId: 'p1', workspace: ws });
    const manifest = JSON.parse(readFileSync(join(ws, 'package.json'), 'utf8'));
    expect(manifest.dependencies['@soostori/payments']).toBe('0.1.3');
    expect(manifest.dependencies.react).toBe('^18.0.0');
    expect(result.merged).toEqual([{ name: '@soostori/payments', version: '0.1.3' }]);
  });

  it('leaves a range the repository wrote, exactly as written', async () => {
    ws = workspace({ dependencies: { '@soostori/payments': '^0.1.0' } });
    const { service } = makeService([
      { packageName: '@soostori/payments', desiredVersionRange: '^0.1.0', latestVersion: '0.1.3' },
    ]);
    const result = await service.apply({ projectId: 'p1', workspace: ws });
    const manifest = JSON.parse(readFileSync(join(ws, 'package.json'), 'utf8'));
    expect(manifest.dependencies['@soostori/payments']).toBe('^0.1.0');
    expect(result.merged).toEqual([]);
    expect(result.skipped[0].reason).toMatch(/range/);
  });

  it('moves an exact declaration only when the range moved on purpose, and never across a major', async () => {
    ws = workspace({ dependencies: { '@soostori/core': '0.2.0' } });
    const { service } = makeService([
      { packageName: '@soostori/core', desiredVersionRange: '^0.2.4', latestVersion: '0.2.6' },
    ]);
    const result = await service.apply({ projectId: 'p1', workspace: ws });
    let manifest = JSON.parse(readFileSync(join(ws, 'package.json'), 'utf8'));
    expect(manifest.dependencies['@soostori/core']).toBe('^0.2.4');
    expect(result.merged).toEqual([{ name: '@soostori/core', version: '^0.2.4' }]);

    // The same move, across a major: the platform does not cross it.
    ws = workspace({ dependencies: { '@soostori/core': '0.2.6' } });
    const major = makeService([
      { packageName: '@soostori/core', desiredVersionRange: '1.0.0', latestVersion: '1.0.0' },
    ]);
    const majorResult = await major.service.apply({ projectId: 'p1', workspace: ws });
    manifest = JSON.parse(readFileSync(join(ws, 'package.json'), 'utf8'));
    expect(manifest.dependencies['@soostori/core']).toBe('0.2.6');
    expect(majorResult.merged).toEqual([]);
    expect(majorResult.skipped[0].reason).toMatch(/major/);
  });

  it('a project without a manifest is told so, not faked over', async () => {
    ws = workspace(null);
    const { service } = makeService([
      { packageName: '@soostori/payments', desiredVersionRange: null, latestVersion: '0.1.3' },
    ]);
    const result = await service.apply({ projectId: 'p1', workspace: ws });
    expect(result.merged).toEqual([]);
    expect(result.skipped[0].reason).toMatch(/no package\.json/);
  });

  it('a project with no choices is a no-op the build never hears about', async () => {
    ws = workspace({ dependencies: { react: '^18.0.0' } });
    const { service } = makeService([]);
    const result = await service.apply({ projectId: 'p1', workspace: ws });
    expect(result.merged).toEqual([]);
    expect(result.skipped).toEqual([]);
    // Nothing was merged: the manifest is byte-for-byte what it was.
    expect(readFileSync(join(ws, 'package.json'), 'utf8')).toBe(
      `${JSON.stringify({ dependencies: { react: '^18.0.0' } }, null, 2)}\n`,
    );
  });

  it('markMerged records what the running build now carries', async () => {
    const { service, prisma } = makeService([]);
    await service.markMerged('p1', [{ name: '@soostori/payments', version: '0.1.3' }]);
    expect(prisma.projectPackageAssignment.updateMany).toHaveBeenCalledWith(
      {
        where: { projectId: 'p1', packageName: '@soostori/payments' },
        data: {
          installedVersion: '0.1.3',
          syncState: 'SYNCHRONIZED',
          lastSyncedAt: expect.any(Date),
          lastError: null,
        },
      },
    );
  });
});
