/// <reference types="node" />
/// <reference types="jest" />

import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(__dirname, '..', '..');

function runNodeAsync(
  args: string[],
  env: NodeJS.ProcessEnv = process.env
): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    execFile(process.execPath, args, { cwd: root, env }, (error, stdout, stderr) => {
      const code = error && typeof error.code === 'number' ? error.code : error ? 1 : 0;
      resolvePromise({ status: code, stdout, stderr });
    });
  });
}

async function withMockServer(
  handler: (
    req: IncomingMessage,
    body: string,
    res: ServerResponse
  ) => void | Promise<void>,
  run: (url: string) => Promise<void>
): Promise<void> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      Promise.resolve(handler(req, Buffer.concat(chunks).toString('utf8'), res)).catch((err) => {
        res.statusCode = 500;
        res.end(String(err));
      });
    });
  });

  await new Promise<void>((resolvePromise) => {
    server.listen(0, '127.0.0.1', () => resolvePromise());
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to bind mock HTTP server');
  }

  try {
    await run(`http://127.0.0.1:${address.port}/api/releases/register`);
  } finally {
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  }
}

describe('FlareRelease Android registration', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const directory of tempDirs.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('builds a registration without selecting a channel', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'flare-android-registration-'));
    tempDirs.push(workDir);
    const apkDir = join(workDir, 'apk');
    mkdirSync(apkDir);
    writeFileSync(join(apkDir, 'UniClip-1.3.0-arm64-v8a.apk'), 'apk-data');
    const manifestPath = join(workDir, 'beta.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({
        version: '1.3.0.166-beta1',
        tagName: 'v1.3.0.166-beta1',
        prerelease: true,
        pub_date: '2026-08-21T00:00:00.000Z',
        notes: { en: 'English notes', zh: '中文说明' },
        assets: [{ name: 'UniClip-1.3.0-arm64-v8a.apk', sha256: 'abc123' }],
      })
    );
    const outputPath = join(workDir, 'registration.json');

    execFileSync(
      'node',
      [
        'scripts/build-flare-release-registration.mjs',
        '--manifest',
        manifestPath,
        '--apk-dir',
        apkDir,
        '--source',
        'github-actions:run-123',
        '--output',
        outputPath,
      ],
      { cwd: root }
    );

    const registration = JSON.parse(readFileSync(outputPath, 'utf8'));
    expect(registration).toMatchObject({
      product: 'android',
      version: '1.3.0.166-beta1',
      prerelease: true,
      artifacts: [
        {
          platform: 'android',
          architecture: 'arm64-v8a',
          filename: 'UniClip-1.3.0-arm64-v8a.apk',
          r2Key: 'android/artifacts/v1.3.0.166-beta1/UniClip-1.3.0-arm64-v8a.apk',
          size: 8,
          sha256: 'abc123',
        },
      ],
    });
    expect(registration).not.toHaveProperty('channel');
  });

  it('rejects a missing APK', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'flare-android-registration-'));
    tempDirs.push(workDir);
    const manifestPath = join(workDir, 'beta.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({
        assets: [{ name: 'missing.apk', sha256: 'abc123' }],
      })
    );

    expect(() =>
      execFileSync(
        'node',
        [
          'scripts/build-flare-release-registration.mjs',
          '--manifest',
          manifestPath,
          '--apk-dir',
          workDir,
          '--output',
          join(workDir, 'registration.json'),
        ],
        { cwd: root, stdio: 'pipe' }
      )
    ).toThrow();
  });
});

describe('FlareRelease iOS registration', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const directory of tempDirs.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('builds a product-version-build-v1 payload without artifacts or channel', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'flare-ios-registration-'));
    tempDirs.push(workDir);
    const changelogDir = join(workDir, 'changelogs');
    mkdirSync(changelogDir);
    writeFileSync(join(changelogDir, 'v2.4.0.203.ios.en.md'), '- Fix share sheet\n');
    writeFileSync(join(changelogDir, 'v2.4.0.203.ios.zh.md'), '- 修复分享面板\n');
    const outputPath = join(workDir, 'registration.json');

    execFileSync(
      'node',
      [
        'scripts/build-flare-release-registration.mjs',
        '--product',
        'ios',
        '--version',
        '2.4.0',
        '--build-number',
        '203',
        '--tag',
        'v2.4.0.203',
        '--prerelease',
        'false',
        '--published-at',
        '2026-08-20T08:00:00.000Z',
        '--changelog-dir',
        changelogDir,
        '--source',
        'github-actions:UniClipboard/UniClip:999',
        '--output',
        outputPath,
      ],
      { cwd: root }
    );

    const registration = JSON.parse(readFileSync(outputPath, 'utf8'));
    expect(registration).toEqual({
      product: 'ios',
      version: '2.4.0',
      buildNumber: '203',
      tagName: 'v2.4.0.203',
      prerelease: false,
      publishedAt: '2026-08-20T08:00:00.000Z',
      source: 'github-actions:UniClipboard/UniClip:999',
      notes: {
        en: '- Fix share sheet',
        zh: '- 修复分享面板',
      },
    });
    expect(registration).not.toHaveProperty('artifacts');
    expect(registration).not.toHaveProperty('channel');
  });

  it('rejects non-semver iOS versions and non-canonical build numbers', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'flare-ios-registration-'));
    tempDirs.push(workDir);
    const outputPath = join(workDir, 'registration.json');

    for (const [version, buildNumber] of [
      ['2.4.0.203', '203'],
      ['2.4.0-alpha.1', '203'],
      ['2.4.0', '0203'],
      ['2.4.0', '0'],
      ['2.4.0', 'abc'],
    ]) {
      expect(() =>
        execFileSync(
          'node',
          [
            'scripts/build-flare-release-registration.mjs',
            '--product',
            'ios',
            '--version',
            version,
            '--build-number',
            buildNumber,
            '--tag',
            'v2.4.0.203',
            '--prerelease',
            'true',
            '--output',
            outputPath,
          ],
          { cwd: root, stdio: 'pipe' }
        )
      ).toThrow();
    }
  });
});

describe('FlareRelease registration client', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const directory of tempDirs.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  function writePayloadFixture(): { inputPath: string; outputPath: string } {
    const workDir = mkdtempSync(join(tmpdir(), 'flare-register-client-'));
    tempDirs.push(workDir);
    const inputPath = join(workDir, 'registration.json');
    const outputPath = join(workDir, 'response.json');
    writeFileSync(
      inputPath,
      JSON.stringify({
        product: 'ios',
        version: '2.4.0',
        buildNumber: '203',
        tagName: 'v2.4.0.203',
        prerelease: true,
        publishedAt: '2026-08-20T08:00:00.000Z',
        source: 'github-actions:UniClipboard/UniClip:42',
        notes: { en: 'Notes', zh: '说明' },
      })
    );
    return { inputPath, outputPath };
  }

  const authEnv = {
    ...process.env,
    FLARE_RELEASE_ACCESS_CLIENT_ID: 'test-client-id',
    FLARE_RELEASE_ACCESS_CLIENT_SECRET: 'test-client-secret',
  };

  it('retries while TestFlight build is not yet visible and succeeds when ready', async () => {
    const { inputPath, outputPath } = writePayloadFixture();
    let attempts = 0;
    let receivedHeaders: IncomingMessage['headers'] = {};

    await withMockServer(
      (req, _body, res) => {
        attempts += 1;
        receivedHeaders = req.headers;
        if (attempts < 3) {
          res.statusCode = 409;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              error: 'Expected exactly one TestFlight build for 2.4.0 (203), found 0',
            })
          );
          return;
        }
        res.statusCode = 201;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: { id: 'rel_123', status: 'ready' } }));
      },
      async (url) => {
        const result = await runNodeAsync(
          [
            'scripts/register-flare-release.mjs',
            '--input',
            inputPath,
            '--url',
            url,
            '--output',
            outputPath,
            '--max-testflight-attempts',
            '4',
            '--testflight-retry-delay-ms',
            '10',
          ],
          authEnv
        );

        expect(result.status).toBe(0);
        expect(attempts).toBe(3);
        expect(receivedHeaders['cf-access-client-id']).toBe('test-client-id');
        expect(receivedHeaders['cf-access-client-secret']).toBe('test-client-secret');
        expect(JSON.parse(readFileSync(outputPath, 'utf8'))).toEqual({
          data: { id: 'rel_123', status: 'ready' },
        });
      }
    );
  });

  it('retries transient 5xx responses and succeeds when the server recovers', async () => {
    const { inputPath, outputPath } = writePayloadFixture();
    let attempts = 0;

    await withMockServer(
      (_req, _body, res) => {
        attempts += 1;
        if (attempts === 1) {
          res.statusCode = 503;
          res.end('Upstream temporarily unavailable');
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: { status: 'ready' } }));
      },
      async (url) => {
        const result = await runNodeAsync(
          [
            'scripts/register-flare-release.mjs',
            '--input',
            inputPath,
            '--url',
            url,
            '--output',
            outputPath,
            '--max-transient-attempts',
            '3',
            '--transient-retry-base-delay-ms',
            '10',
          ],
          authEnv
        );

        expect(result.status).toBe(0);
        expect(attempts).toBe(2);
      }
    );
  });

  it.each([
    ['auth 401', 401, JSON.stringify({ error: 'Unauthorized' })],
    ['auth 403', 403, JSON.stringify({ error: 'Forbidden' })],
    [
      'missing TestFlight integration config (503)',
      503,
      JSON.stringify({ error: 'TestFlight integration is not configured' }),
    ],
    [
      'non-transient validation 422',
      422,
      JSON.stringify({ error: 'TestFlight build 2.4.0 (203) is expired' }),
    ],
  ])('fails fast without retrying on %s', async (_label, statusCode, body) => {
    const { inputPath } = writePayloadFixture();
    let attempts = 0;

    await withMockServer(
      (_req, _body, res) => {
        attempts += 1;
        res.statusCode = statusCode;
        res.end(body);
      },
      async (url) => {
        const result = await runNodeAsync(
          [
            'scripts/register-flare-release.mjs',
            '--input',
            inputPath,
            '--url',
            url,
            '--max-testflight-attempts',
            '5',
            '--testflight-retry-delay-ms',
            '10',
            '--max-transient-attempts',
            '5',
            '--transient-retry-base-delay-ms',
            '10',
          ],
          authEnv
        );

        expect(result.status).not.toBe(0);
        expect(attempts).toBe(1);
      }
    );
  });

  it('fails when TestFlight build never becomes visible within the retry budget', async () => {
    const { inputPath } = writePayloadFixture();
    let attempts = 0;

    await withMockServer(
      (_req, _body, res) => {
        attempts += 1;
        res.statusCode = 404;
        res.end('Expected exactly one TestFlight build for 2.4.0 (203), found 0');
      },
      async (url) => {
        const result = await runNodeAsync(
          [
            'scripts/register-flare-release.mjs',
            '--input',
            inputPath,
            '--url',
            url,
            '--max-testflight-attempts',
            '3',
            '--testflight-retry-delay-ms',
            '10',
          ],
          authEnv
        );

        expect(result.status).not.toBe(0);
        expect(attempts).toBe(3);
      }
    );
  });

  it('fails when FlareRelease returns a 2xx status other than ready', async () => {
    const { inputPath } = writePayloadFixture();

    await withMockServer(
      (_req, _body, res) => {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: { status: 'draft' } }));
      },
      async (url) => {
        const result = await runNodeAsync(
          [
            'scripts/register-flare-release.mjs',
            '--input',
            inputPath,
            '--url',
            url,
          ],
          authEnv
        );

        expect(result.status).not.toBe(0);
      }
    );
  });
});
