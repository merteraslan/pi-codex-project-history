import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchProjectHistory } from '../src/search.mjs';

const raw = value => Date.parse(value) / 1000;
const at = raw('2026-12-02T10:00:00Z');
const thread = 'b195701a-e6c0-4bc1-a591-22fb6c7a0f67';
const other = '388844b8-7717-4714-8eb1-aa1c1787d47b';
const bounds = { query: 'docker compose', from: '2026-11-30T00:00:00+03:00', to: '2026-12-07T00:00:00+03:00' };

test('matches user-supplied alternatives literally and groups action evidence by folder', async () => {
  const result = await searchProjectHistory(async (method, params) => {
    if (method === 'thread/list') {
      assert.equal(params.useStateDbOnly, true);
      assert.equal(params.currentAccountOnly, true);
      return { data: [{ id: thread, name: 'Test build', updatedAt: at, cwd: 'C:\\Projects\\Example' },
        { id: other, name: 'Old discussion', updatedAt: at, cwd: 'C:\\Projects\\Notes' }] };
    }
    assert.equal(method, 'thread/turns/list');
    return { data: [{
      startedAt: at, completedAt: at + 60, itemsView: 'full',
      items: params.threadId === thread ? [
        { type: 'commandExecution', command: 'Docker Compose up --secret example',
          startedAtMs: at * 1000 + 123, status: 'completed' },
        { type: 'fileChange', changes: [{ path: 'compose.yaml', diff: 'private full diff' }], status: 'completed' },
        { type: 'fileChange', changes: [{ path: 'composeXyaml' }], status: 'completed' },
        { type: 'commandExecution', command: 'docker compose', startedAtMs: (at + 10 * 86400) * 1000 },
        { type: 'reasoning', text: 'Docker Compose private reasoning' },
      ] : [{ type: 'userMessage', content: [{ type: 'text', text: 'Could Docker Compose work here?' }] }],
    }] };
  }, { ...bounds, additionalTerms: ['compose.yaml', 'Dockerfile'] });
  assert.equal(result.totalProjects, 2);
  assert.deepEqual(result.searchTerms, ['docker compose', 'compose.yaml', 'Dockerfile']);
  assert.deepEqual(result.projects[0].matches.map(match => match.kind), ['command', 'file_change']);
  assert.deepEqual(result.projects[0].matches.map(match => match.clue), ['Docker Compose', 'compose.yaml']);
  assert.equal(result.projects[1].matches[0].kind, 'mention');
  assert.match(result.projects[0].matches[0].url, /^thread:\/\//);
  assert.equal(result.projects[0].matches[0].at, '2026-12-02T10:00:00.123Z');
  assert.equal(result.coverageIncomplete, false);
  assert.doesNotMatch(JSON.stringify(result), /--secret example|private full diff|Could Docker Compose work here|private reasoning/);
});

test('matches Unreal terminology only when explicitly supplied', async () => {
  const call = async method => method === 'thread/list'
    ? { data: [{ id: thread, updatedAt: at, cwd: '/project' }] }
    : { data: [{ startedAt: at, completedAt: at + 60, items: [
      { type: 'commandExecution', command: 'UnrealEditor Example.uproject', startedAtMs: at * 1000 },
      { type: 'fileChange', changes: [{ path: 'Example.uproject' }], status: 'completed' },
    ] }] };
  const query = { ...bounds, query: 'Unreal Engine' };
  assert.equal((await searchProjectHistory(call, query)).totalProjects, 0);
  const explicit = await searchProjectHistory(call, { ...query, additionalTerms: ['UnrealEditor', '.uproject'] });
  assert.deepEqual(explicit.projects[0].matches.map(match => match.clue), ['UnrealEditor', '.uproject']);
});

test('reports incomplete coverage for a failed read and follows turn pages', async () => {
  const result = await searchProjectHistory(async (method, params) => {
    if (method === 'thread/list') return { data: [{ id: thread, updatedAt: at, cwd: '/project' },
      { id: other, updatedAt: at, cwd: '/unavailable' }] };
    if (params.threadId === other) throw new Error('read failed');
    if (!params.cursor) return { data: [], nextCursor: 'next' };
    return { data: [{ startedAt: at, completedAt: at + 1, items: [
      { type: 'agentMessage', text: 'Docker Compose came up in planning.' },
    ] }] };
  }, { ...bounds, includeExcerpts: true });
  assert.equal(result.skippedThreads, 1);
  assert.equal(result.coverageIncomplete, true);
  assert.equal(result.projects[0].matches[0].excerpt, 'Docker Compose came up in planning.');
});

test('rejects invalid additional terms before querying Codex', async () => {
  for (const additionalTerms of ['Dockerfile', [' '], [34], ['x'.repeat(121)], Array(12).fill('Dockerfile')]) {
    await assert.rejects(searchProjectHistory(() => assert.fail('unexpected query'), {
      ...bounds, additionalTerms,
    }), /up to 11 additional search terms/);
  }
});

test('rejects ambiguous date bounds without querying Codex', async () => {
  await assert.rejects(searchProjectHistory(() => assert.fail('unexpected query'), {
    ...bounds, from: '2026-11-30',
  }), /explicit ISO 8601/);
});
