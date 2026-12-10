# dsh-move-session

English | [中文](README.zh.md)

Move a DSH session — and its entire history — to another folder, straight from the sidebar.

Right-click a session row (or open its `…` menu) and choose **Move to another folder…**. Pick a folder, confirm, and the session is relocated: the log, the stored working directory, the projection cache and the workspace membership all follow. Nothing is rewritten before a full backup exists, and a failed move is rolled back.

![The session row menu with the move action](assets/screenshot-menu.png)

![The folder picker](assets/screenshot-dialog.png)

## Install

```sh
dsh plugin --profile web add github:wicky6666/dsh-move-session
```

Or install the prebuilt tarball from the latest release (same bits, no git resolution):

```sh
dsh plugin --profile web add https://github.com/wicky6666/dsh-move-session/releases/download/v0.1.1/dsh-move-session-0.1.1.tgz
```

Then restart the DSH host that serves the Web UI. In the app you can also open **Plugins → Add plugin**, paste `github:wicky6666/dsh-move-session`, and install it there.

The package has no build step, install scripts, or native modules, so installing from this repository is the same as installing a published tarball. An npm release may follow; until then the GitHub source is the canonical install.

## Requirements

- DSH `>=0.2.2-rc.5 <0.3.0` (declared through `engines.dsh`).
- A Web or Desktop profile with the workspace sidebar (the client half adds the row action).
- Sessions must be stored by the shipped JSONL persistence backend — the log rewrite understands its zstd/plain generations.
- A Node.js build with zstd support (Node 22.15+ or 23.8+); DSH's own session store needs it too.

## Usage

1. Right-click a session in the left sidebar. The native session menu opens; **Move to another folder…** sits between *Copy Session ID* and *Multi-select*.
2. A small browser opens at the session's current folder. Use **Up** (the arrow left of the path) or the folder rows to navigate. Hidden folders (`.name`) are skipped to keep the list readable.
3. The primary button is disabled while the target equals the session's current folder, or while a directory read is in flight.
4. Confirm with **Move here**. The dialog closes, a toast names the destination workspace, and the row moves to that workspace in the sidebar — no page reload needed.

The same action is available from the `…` menu of a session row.

## What actually moves

For a session stored at `~/.dsh/sessions/--<encoded-old-dir>--/<session-id>/`:

1. **The log directory** is renamed into the project folder of the target path (`--<encoded-new-dir>--`). The target folder is created when missing; the old project folder is removed when it becomes empty.
2. **The persisted header** (`cwd`) is rewritten atomically: the first zstd frame is decoded, the header record is patched, recompressed, written to a temporary file, fsynced and renamed over the log. Record count and the new header are verified before the call returns.
3. **The projection cache** is updated through the storage domain's in-memory table (the same state every cache read uses), so the sidebar keeps the session's title, time and working directory instead of falling back to *Untitled*.
4. **Workspace membership** is transferred with the registry's public `detachSession` / `attachSession`: the session leaves its old workspace and joins the workspace registered for the target folder, which is created when it does not exist yet.

The session stays a single session: same id, same history, same title.

## Safety

- **Backup first.** Every move copies the whole session directory to `~/.dsh/.dsh-move-session-backup/<timestamp>-<pid>/` before touching anything.
- **Rollback on failure.** If a step after the directory move fails (header rewrite, cache update, workspace attach), the header is restored, the directory is moved back, and the old workspace is re-attached before the error is returned.
- **Duplicate detection.** If the same session id appears in more than one project folder, the move is refused with an explanation instead of guessing which copy is real.
- **Atomic writes.** Header and cache files are written through a temporary file, fsynced, then renamed; a leftover `.tmp-*` file is removed on failure.
- **Per-session serialization.** Two concurrent move requests for one session run one after the other, so a double click cannot interleave two renames.
- **Loopback-only routes.** The Host routes reject non-loopback peers, unexpected `Host` headers, and cross-origin requests; the browser half only calls same-origin URLs.

Nothing is deleted except the empty old project folder and the (already backed-up) source directory after it has been reproduced at the target. The backup is never removed automatically.

## Security notes

Both Host routes ask the composition's `connection` service for admission first: the DSH Host/Origin fence and the browser login cookie gate every request, and an unauthenticated caller gets `401`. On top of that they bind loopback and reject an unexpected `Host` header or a cross-origin `Origin`. A composition without that service falls back to the loopback fence alone.

The plugin makes no network requests, sends no telemetry, and writes only under `~/.dsh` (the session store and its own backup directory).

## Tests

```sh
npm test
```

Runs `node:test` cases for the readable project key (including the intended lossy collision), the header-only frame rewrite, and the refusals for a moved header and a malformed first frame. CI (`.github/workflows/test.yml`) runs the same tests plus `node --check` on both halves for every push and pull request.

## Limits

- A session with a **running turn** is refused — stop it first.
- The session **currently open in the window you are using** is refused — switch to another session first. Other open windows are not consulted; a session open elsewhere is detached while its files move, so it stops updating until reopened.
- Sessions with **no stored working directory** are not moved.
- Background jobs of the moving session are not stopped; if one writes while the move runs, the session is still moved, but the job's own output may land in the old workspace.
- Path encoding follows DSH's readable project keys, which are lossy: two folders whose keys collide share one project directory. Moving between them updates the header and the workspace, not the folder on disk.
- Tested on Linux. The rewrite uses Node's `zstandard` support (Node 22+); Windows drive-letter paths are encoded by the same rules but were not exercised.

## Troubleshooting

| Message | Meaning / fix |
|---|---|
| `The session is running; stop it before moving` | A turn is in progress. Stop it (or wait) and retry. |
| `This session is open in this window; switch away before moving it` | The row is the conversation on screen. Open another session, then move it. |
| `The target is the session's current directory` | Pick a different folder; the primary button is disabled for this case anyway. |
| `This session appears in more than one folder (duplicate logs)` | The same session id exists under two project folders (usually a hand-made copy or a leftover symlink). Remove the stray copy first; the plugin refuses to guess. |
| `The target folder already holds a session directory with this id` | A directory for this session already exists in the target project folder. Rename or remove it, then retry. |
| `The session log failed validation; the move was stopped` | The log could not be decoded or its record count changed. The original log is untouched; the backup is in `~/.dsh/.dsh-move-session-backup/`. |
| `A filesystem operation failed (a file may be busy)` | A rename/copy was denied (permissions, busy file, full disk). Retry after closing whatever holds the file. |

Errors leave the session where it was; the dialog stays open with the reason so the folder can be changed and retried.

## Backup and restore

Backups live in `~/.dsh/.dsh-move-session-backup/<timestamp>-<pid>/<session-id>/`. Each contains a complete session directory (log plus `session.lock` if present).

To restore by hand:

```sh
# stop the DSH host first
cp -a ~/.dsh/.dsh-move-session-backup/<stamp>/<session-id> \
      ~/.dsh/sessions/--<encoded-current-directory>--/
```

The header inside the backup still records the directory the session was moved *from*, so the project folder you copy it into should match that header — or rewrite the header the way the plugin does if you intend to change it.

Delete old backups whenever you like; nothing else reads them.

## Compatibility

- DSH `0.2.2-rc.5` is the tested host. The plugin uses the workspace registry's public `detachSession` / `attachSession`, the persistence `list()` snapshot contract, and the session store's `flush`/`detach` when a session is live. It reads the projection cache through the storage domain table.
- The meta title/description shown in the app come from `locale/*.json`; the detail page is `docs/DETAIL.md`.
- No build step, no install scripts, no native modules.

## Uninstall

```sh
dsh plugin --profile web remove dsh-move-session
```

or remove the bundle in **Plugins**. Sessions already moved stay where they are — the plugin only changes where they live, never their content.

## Development

```sh
node --check src/index.js && node --check src/client.js
```

The Host half is a plain Cordis plugin (`export function apply(ctx)`) that registers two loopback JSON routes. The browser half is a classic client bundle: it registers one `sidebar.workspaces.session.menu.item` contribution (which the sidebar renders in both the `…` menu and the right-click context menu) plus two `shell.overlay` seats (dialog and toast).

## License

MIT © 2026 wicky6666
