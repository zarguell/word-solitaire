# Runtime and dependency policy

Deliverable: this file records runtime pins and deferred upgrades so the next
person knows what is deliberate and what is merely pending.

## Node.js

`.nvmrc` pins Node **24**. Two things read it:

- Local shells use it for `nvm use`.
- Cloudflare **Workers Builds** reads it as `NODE_VERSION` for every deploy.

### Why not Node 26

The Workers Builds image is not ours to upgrade. From Cloudflare's
[build image docs](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/):

| | Value |
| --- | --- |
| Default Node | 24.22.1 |
| Preinstalled | 22.23.4 and 24.22.1 |
| Major-version policy | moves to the next LTS with 3 months' notice |

Requesting a version the image does not carry makes the build fail, which is
what happened to PR #2 (`.nvmrc` 24 → 26, preview build failed on `0df79b6`).

Nothing in the project needs Node 26. The suite passes on 24 and on 26; the
version only has to match what the build image ships, so **24** is the correct
pin until Cloudflare moves.

### How the upgrade is deferred

`renovate.json` holds a `packageRules` entry that matches Renovate's `nvm`
manager for **major** updates and sets `dependencyDashboardApproval: true`.
That keeps the Node 26 update listed on the Dependency Dashboard issue but
creates no PR — Renovate's own description of the option is "updates need
manual approval from the Dependency Dashboard issue before PRs are created".
The rule uses `matchManagers: ["nvm"]`, `matchDatasources: ["node-version"]`
and `matchUpdateTypes: ["major"]`, which is the exact shape the `nvm` manager
emits for `.nvmrc` (`depName: node`, datasource `node-version`).

Minor and patch updates are untouched: they still flow normally, and Cloudflare
tracks the latest 24.x by default anyway.

### Re-enabling major upgrades

1. Confirm the current build image lists Node 26 — check the build-image docs
   table above, or read the Node version in a Workers Builds log.
2. Delete the `packageRules` entry from `renovate.json`.
3. Bump `.nvmrc` to the version actually verified in step 1 (for example
   `26.13.1`, not a bare `26`).
4. Run `npm ci && npm test` on that version before merging.
5. Deploy and watch the first Workers Build.

Close PR #2 rather than merging it: it is 8 commits behind `main` and its
branch runs 29 tests against the 40 on `main`, so merging it would also drop
coverage.

### Verifying the config

The rule was validated with Renovate's own validator:

```bash
npx --yes --package renovate renovate-config-validator renovate.json
```
