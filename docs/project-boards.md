# Project boards

A project board is a board whose agents run in a code folder. This page says what friday builds for it. The design and
its reasons are in the captain's handoffs (project-boards.md for the model, landing-changes.md §7 for Merge, PR and
cleanup).

## An example

John picks the folder ~/Desktop/dxsktop/friday with **New project board…** in the sidebar.

1. friday finds or makes the **project** for that folder (one project per folder) and a board in it. The board shows
   under the project's name in the sidebar.
2. John asks the board's coordinator to change the retry to exponential backoff. The coordinator runs **in the project
   folder**. It has full access (`full-access`), so it can read and edit files there; it does not wait for approval prompts.
3. The coordinator calls **delegate**. friday makes a **git worktree** from the HEAD of John's checkout, on the branch
   friday/implement-backoff, in userData/worktrees. A subagent starts in its own session, in that worktree, with edits
   accepted there only.
4. The subagent edits config/queue.ts and adds a note on the board with `code: { path, startLine, endLine }`. The note
   links to a **code ref** for those lines.
5. The run ends. friday commits what the subagent left, records end_sha, writes refs/friday/runs/<runId>, and links the
   run to a 'diff' code ref (base_sha..end_sha).
6. John opens **Changes** on the project and clicks **Merge into main**. friday dry-runs the merge with
   `git merge-tree --write-tree`, saves refs/friday/pre-merge/<id>, makes a merge commit, removes the worktree and
   deletes the branch.

```mermaid
flowchart LR
  C["Coordinator<br/>project folder, full access"] -- delegate --> W["Subagent<br/>own worktree, edits"]
  W -- "finish: commit, end_sha" --> D["Changes card"]
  D -- "Merge (dry run first)" --> R[("John's checkout")]
  D -- "Open PR (gh)" --> GH[("GitHub")]
  D -- Discard --> X["snapshot ref, then removed"]
```

## Where each session runs

| Session | cwd | settingSources | File edits |
|---|---|---|---|
| Coordinator, no project | userData/scratch/<boardId> | none | full access |
| Coordinator, project | the project folder | user, project, local | full access |
| Subagent, isolation "worktree" | its worktree | user, project, local | accepted (acceptEdits) |
| Subagent, isolation "shared" | the project folder | user, project, local | off |

`resolveSessionPlace` in src/main/coordinator/cwd.ts decides. The cwd is part of the native session's identity: when it
changes (a board moves into a project, a folder is relinked), friday opens a new native session and hands over its own
transcript. A missing project folder stops the turn with a reason.

## Landing a change

- **Merge** refuses, with nothing changed, when the checkout is detached, on another branch than the worktree came from,
  mid-merge, or has uncommitted edits to tracked files. friday never stashes.
- A **conflict** never touches the checkout: friday merges the target into the subagent's branch inside its worktree and
  starts an agent there with the conflict list. John reviews the new change and merges again.
- **Undo merge**: `git reset --keep` to the saved HEAD while the merge is still HEAD and the checkout is clean, else
  `git revert -m 1`. The branch comes back at the run's commits.
- **Open PR**: push, then `gh pr create` against origin's default branch. friday follows the PR with `gh pr view`.
- **Discard**: uncommitted files go to refs/friday/snapshots/<id>, the tip to refs/friday/discarded/<id>, then the
  folder and branch go.

## Cleanup

At launch (after 10 s), every 30 minutes, and on **Clean up landed**: `WorktreeManager.sweep()`.

- A merged, discarded or removed worktree whose folder is still there loses it (`git worktree remove`, no --force).
- A PR merged with the exact head SHA friday pushed (a squash too) has landed: folder removed, branch deleted with -D.
- An open worktree whose folder is gone becomes 'removed' (its branch has the work) or 'missing'.
- A folder under userData/worktrees that no row knows: its HEAD is kept at refs/friday/orphans/<name>, then it is removed
  when git can do it without --force. A folder with no .git (a failed create) is deleted.
- Nothing with a run working in it is touched (the run also holds a `git worktree lock`), and nothing is removed for its
  age or size. Size is a warning: `storage()` reports the total against 20 GB.

## The data

Migration 2 in src/main/boards/schema.ts: projects, project_folders, boards.project_id, sessions.cwd, worktrees,
runs.worktree_id/base_sha/end_sha, code_refs, and links rebuilt so from_kind and to_kind accept 'code_ref'.
