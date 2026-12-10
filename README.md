# Codex Project History for Screenpipe and Pi

Search your saved local Codex conversations for a topic, exact phrase, command, or filename. The extension queries the local Codex App Server on demand and returns dated matches grouped by working directory, with links to the original chats.

## Example questions

- Which Codex chats mentioned “database migration” this month?
- Where did I run `npm publish` in the last seven days? Show the commands and chat links.
- Which chats changed `vite.config.ts` last week?
- Find chats from last week that mention any of “docker compose”, “Dockerfile”, or “compose.yaml”.

Search matches text in user and assistant messages, recorded commands, and changed file paths. Results label message matches as mentions and show the type and status of recorded actions when available. Search terms are case-insensitive literal substrings. A result can match any of the supplied terms.

In chat, list the terms you want to match. For a direct tool call, pass the first term in `query` and up to 11 alternatives in `additionalTerms`. The response includes the terms searched.

```json
{
  "query": "docker compose",
  "additionalTerms": ["Dockerfile", "compose.yaml"]
}
```

## Requirements and installation

- A local Codex CLI whose App Server supports `thread/list` and paginated `thread/turns/list` with full items.
- Screenpipe's Pi chat runtime or Pi with community packages enabled.
- Codex on the chat process's `PATH`. Set `CODEX_HISTORY_CODEX` to the absolute path of the installed Codex executable if needed.

In Screenpipe, search **Connections → AI tools → Manage → Tools → Community** for `pi-codex-project-history` and enable it. Start a fresh Pi chat and try one of the questions above.

To install directly in Pi:

```sh
pi install npm:pi-codex-project-history
```

To try a source checkout in Pi without installing it permanently:

```sh
pi --extension ./extension.mjs
```

## What gets read

The extension starts a temporary Codex App Server using local standard input/output. It allows only `thread/list` and `thread/turns/list` after protocol initialization. It requests account-scoped discovery on supported Codex versions. It creates no conversation index, sends no network requests of its own, and never starts or resumes a Codex chat.

The chat's selected model receives the matching titles, folder paths, timestamps, and clues. Message excerpts are disabled by default. Ask for a short excerpt only when needed. The extension does not return command output, diffs, or reasoning.

Calendar periods are resolved by the chat using the user's time zone. Direct calls without dates default to a rolling seven-day window. The maximum is 31 days per search. Archived chats are opt-in. Results group by recorded working directory, so a separate worktree may appear separately. Queries are bounded by thread and turn page limits. Read errors, untimed items and exceeded scan limits are reported as incomplete coverage. Use the returned links to open the full chats. Use Screenpipe screen history to establish what was in the foreground.

## Verify

```sh
node --test test/search.test.mjs
npm pack --dry-run
```

In a normal chat, use a topic present in a known local Codex session. Verify the working directory, date and chat link against the original conversation.
