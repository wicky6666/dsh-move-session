# Session mover

Right-click a session in the sidebar and choose **Move to another folder…** to relocate it.

The move is a real relocation, not a filter change:

- the session log moves into the project directory of the target path and its persisted header records the new working directory;
- the projection cache identity follows, so the sidebar keeps the session title and time;
- the session is detached from its old workspace and attached to the workspace registered for the target directory, which is created when it does not exist yet;
- a copy of the session directory is kept under `~/.dsh/.dsh-move-session-backup/` before anything is rewritten;
- a failure after the directory move rolls the header, the directory and the workspace membership back.

## Limits

- Two move requests for one session run one after another; a session id found in more than one project directory is refused instead of guessed.
- A session with a running turn is refused; stop the turn first.
- The session open in the current window is refused; switch to another session first. Other open windows are detached while the files move, so they stop updating until reopened.
- Sessions whose stored header has no working directory are not moved.
