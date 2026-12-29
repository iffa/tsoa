# Development

Use the Node version in `.nvmrc` and pnpm 12. Before submitting a change, run `pnpm install`, `pnpm build`, `pnpm test`, and `pnpm check`, in that order.

## Tests

- `tests/unit` tests specific functions and classes. Prefer these. They are faster and can assert more detail.
- `tests/integration` sends API requests to generated routes. `tests/prepare.ts` generates those routes from the fixture controllers before the tests run.

A bug fix needs a test that fails without it.

## Releasing

`@iffa/tsoa`, `@iffa/tsoa-cli` and `@iffa/tsoa-runtime` share one version.

1. Set the new `version` in `packages/runtime`, `packages/cli` and `packages/tsoa`, and commit as `chore: release <version>` on `master`.
2. Run the **Release** workflow from the Actions tab. It builds, checks and publishes the three packages with provenance. Versions already on npm are skipped.

The workflow publishes through npm trusted publishing (OIDC). Each package lists `iffa/tsoa` and `release.yml` as its trusted publisher in its npm settings.
