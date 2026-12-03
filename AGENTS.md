# Repo instructions

## Git push policy

- Commit changes locally as normal, but do not push after every change.
- Hold commits on `main` and push them as one batch once **10 commits** are pending, or when the user marks a stopping point ("push now", "ship it", "stopping point").
- If the pending count reaches 10 in the middle of a request the user is still reviewing, hold the batch and say it is ready instead of pushing mid-request.
- Check the backlog with `git rev-list --count origin/main..HEAD`, and list the queued commit hashes in status updates.
- Pushing to `main` triggers `.github/workflows/android-build.yml`, which builds and uploads the `tycoon-debug-apk` artifact.
- Authenticate pushes with the `GH_TOKEN_MEGA` project secret through an inline credential helper only. Never write the token into a file, a URL, a commit, or command output.
