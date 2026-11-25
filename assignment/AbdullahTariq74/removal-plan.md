# Removing these commits later

All exercise commits live only on the `Abdullah` branch, so the simplest removal is to
delete the branch:

    git push origin --delete Abdullah

Alternatives: `git revert` each commit (keeps history), or `git reset --hard <commit>`
followed by a force push (rewrites the branch's history).
