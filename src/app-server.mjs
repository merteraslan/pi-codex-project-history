import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { isAbsolute } from 'node:path';

const readMethods = new Set(['thread/list', 'thread/turns/list']);

export async function withHistoryServer(run, signal) {
  signal?.throwIfAborted();
  const configured = process.env.CODEX_HISTORY_CODEX;
  if (configured && !isAbsolute(configured)) throw new Error('CODEX_HISTORY_CODEX must be an absolute executable path.');
  const child = spawn(configured || 'codex', ['app-server', '--listen', 'stdio://'], {
    stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: false,
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  let nextId = 0;
  let closedError;
  const fail = (error) => {
    closedError = error;
    for (const callback of pending.values()) callback.reject(error);
    pending.clear();
  };
  const abort = () => fail(new Error('Codex history search was cancelled.'));
  signal?.addEventListener('abort', abort, { once: true });
  child.once('error', () => fail(new Error('Could not launch Codex. Put the Codex CLI on PATH or set CODEX_HISTORY_CODEX.')));
  child.once('exit', () => fail(new Error('Codex App Server exited before returning history.')));
  child.stdin.on('error', () => fail(new Error('The Codex App Server connection closed.')));
  lines.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const callback = pending.get(message.id);
    if (!callback) return;
    pending.delete(message.id);
    if (message.error) {
      const code = Number(message.error.code);
      callback.reject(new Error(`Codex App Server rejected ${callback.method} (code ${code}).`));
    } else {
      callback.resolve(message.result);
    }
  });

  function request(method, params) {
    if (closedError) return Promise.reject(closedError);
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Codex App Server timed out on ${method}.`));
      }, 12_000);
      pending.set(id, { method, resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); } });
      child.stdin.write(JSON.stringify({ method, params, id }) + '\n');
    });
  }

  try {
    await request('initialize', {
      clientInfo: { name: 'pi-codex-project-history', version: '0.1.1' },
      capabilities: { experimentalApi: true },
    });
    child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
    return await run((method, params) => {
      if (!readMethods.has(method)) throw new Error('Operation is outside the read-only history interface.');
      return request(method, params);
    });
  } finally {
    signal?.removeEventListener('abort', abort);
    fail(new Error('Codex history connection closed.'));
    lines.close();
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  }
}
