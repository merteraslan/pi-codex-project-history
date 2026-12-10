import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchProjectHistory } from '../src/search.mjs';

const raw = value => Date.parse(value) / 1000;
const at = raw('2026-12-02T10:00:00Z');
const thread = 'b195701a-e6c0-4bc1-a591-22fb6c7a0f67';
const other = '388844b8-7717-4714-8eb1-aa1c1787d47b';
const bounds = { query: 'Unreal Engine', from: '2026-11-30T00:00:00+03:00', to: '2026-12-07T00:00:00+03:00' };

test('groups recorded Unreal activity by folder and keeps mentions distinct', async () => {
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
        { type: 'commandExecution', command: 'UnrealEditor Example.uproject --secret example',
          startedAtMs: at * 1000 + 123, status: 'completed' },
        { type: 'fileChange', changes: [{ path: 'Example.uproject', diff: 'private full diff' }], status: 'completed' },
        { type: 'commandExecution', command: 'UnrealEditor', startedAtMs: (at + 10 * 86400) * 1000 },
        { type: 'reasoning', text: 'Unreal Engine private reasoning' },
      ] : [{ type: 'userMessage', content: [{ type: 'text', text: 'Could Unreal Engine work here?' }] }],
    }] };
  }, bounds);
  assert.equal(result.totalProjects, 2);
  assert.deepEqual(result.projects[0].matches.map(match => match.kind), ['command', 'file_change']);
  assert.equal(result.projects[1].matches[0].kind, 'mention');
  assert.match(result.projects[0].matches[0].url, /^thread:\/\//);
  assert.equal(result.projects[0].matches[0].at, '2026-12-02T10:00:00.123Z');
  assert.equal(result.coverageIncomplete, false);
  assert.doesNotMatch(JSON.stringify(result), /example --secret|private full diff|Could Unreal Engine work here|private reasoning/);
});

test('reports incomplete coverage for a failed read and follows turn pages', async () => {
  const result = await searchProjectHistory(async (method, params) => {
    if (method === 'thread/list') return { data: [{ id: thread, updatedAt: at, cwd: '/project' },
      { id: other, updatedAt: at, cwd: '/unavailable' }] };
    if (params.threadId === other) throw new Error('read failed');
    if (!params.cursor) return { data: [], nextCursor: 'next' };
    return { data: [{ startedAt: at, completedAt: at + 1, items: [
      { type: 'agentMessage', text: 'Unreal Engine came up in planning.' },
    ] }] };
  }, { ...bounds, includeExcerpts: true });
  assert.equal(result.skippedThreads, 1);
  assert.equal(result.coverageIncomplete, true);
  assert.equal(result.projects[0].matches[0].excerpt, 'Unreal Engine came up in planning.');
});

test('rejects ambiguous date bounds without querying Codex', async () => {
  await assert.rejects(searchProjectHistory(() => assert.fail('unexpected query'), {
    ...bounds, from: '2026-11-30',
  }), /explicit ISO 8601/);
});
