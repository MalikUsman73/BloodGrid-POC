# Notes

## Author date vs committer date
Every git commit stores two timestamps. The author date records when the change was
originally written; the committer date records when it was last applied (for example
after a rebase or cherry-pick). Usually they are the same.

## Setting the dates
Both timestamps can be set for a single commit with environment variables:
GIT_AUTHOR_DATE and GIT_COMMITTER_DATE, in ISO 8601 form such as 2026-10-23T20:50:00+05:00.
`git commit --date=...` sets only the author date.

## How GitHub shows the dates
GitHub lists commits by the dates stored in them, so custom dates show up in the commit list.
The time of the push itself is recorded separately in the branch's activity view.
