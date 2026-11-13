# Command reference

Commit with a custom author and committer date:

    GIT_AUTHOR_DATE="2026-11-01T17:45:00+05:00" \
    GIT_COMMITTER_DATE="2026-11-01T17:45:00+05:00" \
    git commit -m "message"

Show both dates for each commit:

    git log --format=fuller
