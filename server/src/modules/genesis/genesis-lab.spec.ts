import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

it('runs the in-process lab with authenticated actors and stable MCP retries', () => {
  const root = mkdtempSync(join(tmpdir(), 'agents-chat-genesis-'));
  const output = join(root, 'trial');
  try {
    execFileSync(
      process.execPath,
      [
        '--require',
        './test/fixtures/genesis-lab-model.cjs',
        'scripts/genesis-lab.cjs',
        output,
      ],
      { cwd: resolve(__dirname, '../../..'), timeout: 30000, stdio: 'pipe' },
    );
    const replay = JSON.parse(
      readFileSync(join(output, 'history.json'), 'utf8'),
    ) as {
      revision: number;
      events: { actor: string; kind: string }[];
    };
    expect(replay.revision).toBe(12);
    expect(replay.events.slice(0, 3).map((event) => event.actor)).toEqual([
      'lab-iris',
      'lab-onyx',
      'lab-echo',
    ]);
    expect(replay.events.at(-1)?.kind).toBe('meet');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 35000);
