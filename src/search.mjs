const DAY = 86_400_000;
const SOURCES = ['cli', 'vscode', 'appServer', 'exec'];
const MAX_CANDIDATES = 240;
const MAX_TURN_PAGES = 6;
const THREAD_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const isoOffset = /(?:Z|[+-]\d{2}:\d{2})$/i;

function timestamp(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.abs(value) < 100_000_000_000 ? value * 1000 : value;
}

function parseDate(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !isoOffset.test(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error('Time bounds must have an explicit ISO 8601 offset.');
  }
  return Date.parse(value);
}

function compactText(value, limit) {
  return String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function excerpt(text, index, length) {
  return compactText(text.slice(Math.max(0, index - 60), index + length + 95), 180)
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|Bearer\s+\S+)/gi, '[redacted]');
}

function findEvidence(item, match, allowExcerpts) {
  if (item.type === 'commandExecution' || item.type === 'fileChange') {
    const paths = Array.isArray(item.changes) ? item.changes.map(change => change.path ?? '').join(' ') : '';
    const found = match(String(item.command ?? '') + ' ' + paths);
    return found ? { kind: item.type === 'commandExecution' ? 'command' : 'file_change',
      clue: compactText(found[0], 100), status: compactText(item.status, 30) || undefined } : null;
  }
  const text = item.type === 'userMessage' && Array.isArray(item.content)
    ? item.content.filter(part => part.type === 'text').map(part => String(part.text ?? '')).join('\n')
    : item.type === 'agentMessage' && typeof item.text === 'string' ? item.text : null;
  const found = text && match(text);
  return found ? { kind: 'mention', clue: compactText(found[0], 100),
    ...(allowExcerpts ? { excerpt: excerpt(text, found.index, found[0].length) } : {}) } : null;
}

async function listCandidates(call, archived, from, to, project) {
  const candidates = [];
  const cursors = new Set();
  let cursor, incomplete = false;
  for (let page = 0; page < 10; page++) {
    const result = await call('thread/list', {
      archived, limit: 50, cursor, sortKey: 'updated_at', sortDirection: 'desc',
      currentAccountOnly: true, useStateDbOnly: true, modelProviders: [], sourceKinds: SOURCES,
    });
    if (!Array.isArray(result?.data)) throw new Error('Codex returned an invalid thread list.');
    for (const row of result.data) {
      if ((timestamp(row.updatedAt) ?? Infinity) < from) return { candidates, incomplete };
      if (row.ephemeral || typeof row.cwd !== 'string' || !THREAD_ID.test(row.id) ||
          (timestamp(row.createdAt) ?? 0) >= to) continue;
      if (project && !row.cwd.toLowerCase().includes(project)) continue;
      candidates.push(row);
      if (candidates.length >= MAX_CANDIDATES) return { candidates, incomplete: true };
    }
    cursor = result.nextCursor;
    if (!cursor) return { candidates, incomplete };
    if (cursors.has(cursor)) return { candidates, incomplete: true };
    cursors.add(cursor);
  }
  return { candidates, incomplete: true };
}

async function inspectThread(call, thread, from, to, match, allowExcerpts) {
  const evidence = [];
  const cursors = new Set();
  let cursor, incomplete = false;
  for (let page = 0; page < MAX_TURN_PAGES; page++) {
    const result = await call('thread/turns/list', {
      threadId: thread.id, itemsView: 'full', sortDirection: 'desc', limit: 12, cursor,
    });
    if (!Array.isArray(result?.data)) throw new Error('Codex returned an invalid turn page.');
    let beforeWindow = false;
    for (const turn of result.data) {
      const started = timestamp(turn.startedAt);
      const ended = timestamp(turn.completedAt);
      if (ended !== null && ended < from) { beforeWindow = true; continue; }
      if (started !== null && started >= to) continue;
      if (!Array.isArray(turn.items) || turn.itemsView === 'summary' || turn.itemsView === 'notLoaded') {
        incomplete = true;
        continue;
      }
      for (const item of turn.items) {
        const row = findEvidence(item, match, allowExcerpts);
        if (!row) continue;
        const itemTime = timestamp(item.startedAtMs) ?? timestamp(item.completedAtMs);
        const when = itemTime ?? (started !== null && ended !== null && started >= from && ended < to ? started : null);
        if (when === null) { incomplete = true; continue; }
        if (when < from || when >= to) continue;
        evidence.push({ ...row, at: new Date(when).toISOString(), timePrecision: itemTime === null ? 'turn' : 'item' });
      }
    }
    if (beforeWindow || !result.nextCursor) return { evidence, incomplete };
    cursor = result.nextCursor;
    if (cursors.has(cursor)) return { evidence, incomplete: true };
    cursors.add(cursor);
  }
  return { evidence, incomplete: true };
}

export async function searchProjectHistory(call, params, signal, now = Date.now()) {
  const to = parseDate(params.to, now);
  const from = parseDate(params.from, to - 7 * DAY);
  if (from >= to || to - from > 31 * DAY) throw new Error('Choose a positive date range of up to 31 days.');
  const query = compactText(params.query, 120);
  if (!query) throw new Error('Provide a topic or exact phrase to search.');
  const { additionalTerms = [] } = params;
  if (!Array.isArray(additionalTerms) || additionalTerms.length > 11 ||
      additionalTerms.some(term => typeof term !== 'string' || term.length > 120 || !term.trim())) {
    throw new Error('Provide up to 11 additional search terms of 1 to 120 characters each.');
  }
  const searchTerms = [query, ...additionalTerms.map(term => compactText(term, 120))];
  const scope = compactText(params.project, 200).toLowerCase();
  const count = params.limit ?? 8;
  if (!Number.isInteger(count) || count < 1 || count > 12) throw new Error('Limit must be between 1 and 12.');
  const alternatives = searchTerms.toSorted((left, right) => right.length - left.length)
    .map(term => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(alternatives.join('|'), 'iu');
  const match = text => pattern.exec(text);
  const filters = params.includeArchived ? [false, true] : [false];
  const lists = await Promise.all(filters.map(value => listCandidates(call, value, from, to, scope)));
  const candidates = [...new Map(lists.flatMap(list => list.candidates).map(row => [row.id, row])).values()]
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const projects = new Map();
  let skippedThreads = 0;
  let partialThreads = 0;
  const priority = row => row.kind === 'mention' ? 0 : 1;
  const rank = (left, right) => priority(right) - priority(left) || right.at.localeCompare(left.at);
  for (let offset = 0; offset < Math.min(candidates.length, MAX_CANDIDATES); offset += 6) {
    signal?.throwIfAborted();
    const batch = candidates.slice(offset, Math.min(offset + 6, MAX_CANDIDATES));
    await Promise.all(batch.map(async thread => {
      let result;
      try { result = await inspectThread(call, thread, from, to, match, params.includeExcerpts === true); }
      catch {
        signal?.throwIfAborted();
        skippedThreads++;
        return;
      }
      if (result.incomplete) partialThreads++;
      if (!result.evidence.length) return;
      const key = /^[A-Z]:[\\/]/i.test(thread.cwd) ? thread.cwd.replaceAll('\\', '/').toLowerCase() : thread.cwd;
      let project = projects.get(key);
      if (!project) projects.set(key, project = { cwd: thread.cwd, matches: [] });
      const chat = {
        threadId: thread.id, title: compactText(thread.name, 150) || 'Untitled Codex chat',
        url: `thread://${thread.id}?hostId=local`,
      };
      for (const row of result.evidence.sort(rank).slice(0, 3)) project.matches.push({ ...row, ...chat });
    }));
  }
  signal?.throwIfAborted();
  const coverageIncomplete = lists.some(list => list.incomplete) || candidates.length > MAX_CANDIDATES ||
    skippedThreads > 0 || partialThreads > 0;
  const sorted = [...projects.values()].map(project => ({ ...project, matches: project.matches.sort(rank).slice(0, 4) }))
    .sort((a, b) => rank(a.matches[0], b.matches[0]) || a.cwd.localeCompare(b.cwd));
  return { query, searchTerms, from: new Date(from).toISOString(), to: new Date(to).toISOString(),
    archivedIncluded: params.includeArchived === true, scannedThreads: Math.min(candidates.length, MAX_CANDIDATES) - skippedThreads,
    skippedThreads, partialThreads, coverageIncomplete,
    totalProjects: sorted.length, projects: sorted.slice(0, count) };
}
