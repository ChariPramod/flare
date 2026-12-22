import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { inspectLocalDocker } from '../../scripts/local-docker.mjs';

describe('local Docker check', () => {
  const run = (args: string[]) => {
    if (args[0] === 'context') return 'unix:///var/run/docker.sock\n';
    if (args[0] === 'info') return JSON.stringify({ OSType: 'linux' });
    return '2.40.0';
  };
  it('checks a local Linux engine and the Compose plugin without creating resources', () => {
    const execute = vi.fn(run);
    expect(inspectLocalDocker({}, execute)).toEqual({ ok: true, code: 'local-docker-ready' });
    expect(execute.mock.calls.map(([args]) => args[0])).toEqual(['context', 'info', 'compose']);
  });
  it('refuses remote and TCP Docker targets before contacting the daemon', () => {
    for (const endpoint of ['ssh://operator@staging', 'tcp://localhost:2375', 'tcp://host:2376']) {
      const execute = vi.fn(run);
      expect(inspectLocalDocker({ DOCKER_HOST: endpoint }, execute).ok).toBe(false);
      expect(execute).not.toHaveBeenCalled();
    }
    const execute = vi.fn(() => 'ssh://operator@staging');
    expect(inspectLocalDocker({}, execute).code).toBe('local-docker-required');
    expect(execute).toHaveBeenCalledTimes(1);
  });
  it('honors explicit context precedence and refuses unavailable or non-Linux engines', () => {
    expect(
      inspectLocalDocker({ DOCKER_HOST: 'ssh://unused', DOCKER_CONTEXT: 'desktop-linux' }, run).ok,
    ).toBe(true);
    expect(
      inspectLocalDocker({}, () => {
        throw new Error('sensitive failure');
      }),
    ).toEqual({ ok: false, code: 'docker-unavailable' });
    expect(
      inspectLocalDocker({ DOCKER_HOST: 'unix:///socket' }, () => '{"OSType":"windows"}').code,
    ).toBe('linux-containers-required');
  });
});

describe('Docker Desktop PATH bootstrap', () => {
  it.each([
    ['Darwin', false],
    ['Darwin', true],
    ['Linux', false],
  ] as const)('adds only missing Mac installation paths (%s, existing CLI=%s)', (os, existing) => {
    const root = mkdtempSync(join(tmpdir(), 'flare-docker-path-'));
    try {
      const first = join(root, 'existing-bin');
      const user = join(root, 'user install', 'bin');
      const bundle = join(root, 'Docker.app', 'Contents', 'Resources', 'bin');
      for (const path of [first, user, bundle]) mkdirSync(path, { recursive: true });
      if (existing) writeFileSync(join(first, 'docker'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
      writeFileSync(join(user, 'docker'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
      writeFileSync(join(bundle, 'docker-credential-desktop'), '#!/bin/sh\nexit 0\n', {
        mode: 0o700,
      });
      const helper = join(root, 'docker-path.sh');
      writeFileSync(
        helper,
        readFileSync('scripts/docker-path.sh', 'utf8')
          .replace('${HOME:-}/.docker/bin', user)
          .replace('/Applications/Docker.app/Contents/Resources/bin', `"${bundle}"`),
      );
      const initialPath = first;
      const result = spawnSync(
        '/bin/bash',
        [
          '-c',
          `
set -euo pipefail
uname() { printf '%s\\n' "$FIXTURE_OS"; }
source "$1"
source "$1"
printf '%s\\n' "$PATH" "$(command -v docker || true)" "$(command -v docker-credential-desktop || true)" "$DOCKER_HOST" "$DOCKER_CONTEXT" "$DOCKER_CONFIG"
`,
          'fixture',
          helper,
        ],
        {
          env: {
            ...process.env,
            PATH: initialPath,
            FIXTURE_OS: os,
            DOCKER_HOST: 'unix:///unchanged.sock',
            DOCKER_CONTEXT: 'unchanged-context',
            DOCKER_CONFIG: join(root, 'unchanged-config'),
          },
          encoding: 'utf8',
          timeout: 5000,
        },
      );
      expect(result.status).toBe(0);
      const lines = result.stdout.trimEnd().split('\n');
      expect(lines[0]).toBe(os === 'Darwin' ? `${initialPath}:${user}:${bundle}` : initialPath);
      expect(lines[1]).toBe(
        existing ? join(first, 'docker') : os === 'Darwin' ? join(user, 'docker') : '',
      );
      expect(lines[2]).toBe(os === 'Darwin' ? join(bundle, 'docker-credential-desktop') : '');
      expect(lines.slice(3)).toEqual([
        'unix:///unchanged.sock',
        'unchanged-context',
        join(root, 'unchanged-config'),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
