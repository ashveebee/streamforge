# PR title format

PRs are squash-merged, so the **PR title becomes the commit message**. Releases and
the changelog are generated from it, and CI (`PR title` workflow) rejects titles
that don't match:

```
<type>(<optional scope>): <lowercase imperative summary>
```

| Type | Release |
| --- | --- |
| `fix` | patch |
| `feat` | minor |
| `feat!` (or a `BREAKING CHANGE:` footer) | major |
| `perf`, `revert`, `deps` | patch |
| `docs`, `refactor`, `test`, `ci`, `build`, `chore`, `style` | none |

Examples:

- `fix(arr): use API route for Sonarr/Radarr covers so posters load with auth enabled`
- `feat: add Lidarr integration`
- `chore: add FUNDING.yml to enable GitHub Sponsors button`

Rules: start the summary lowercase, use the imperative mood, no trailing period.
See [CONTRIBUTING.md](../CONTRIBUTING.md#commit-messages-and-pr-titles).
