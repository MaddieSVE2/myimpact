---
name: Selective Git pushes and sync
description: Avoiding rebase conflicts and unintended publication after pushing only selected local changes.
---

After pushing selected snapshots on a branch based on GitHub main, reconcile that remote history into local main with a normal merge, not a rebase.

**Why:** Selective snapshots duplicate changes already present in local commits. A later rebase can replay earlier versions over the final snapshot and stop on conflicts. Merge preserves history and can leave the source tree unchanged.

**How to apply:** Preserve any paused rebase state before aborting it, then merge the remote history without rewriting commits. Verify the source tree against the pre-sync state. A subsequent full push still includes all local commits, including deliberately withheld work; warn the user and obtain permission before publishing that work.
