# FixMyPVD

Read before changing `worker/` or `app/`: `docs/development.md`, `docs/api.md`, `docs/engine-sync.md`, `docs/design-direction.md`.

## Checks
- Worker: `cd worker && npm ci && npm run typecheck && npm test`. One file: `npx vitest run test/street.test.ts`.
- Portal simulator (real Chromium, no city traffic): `cd worker && npm run test:sim`. Needs `npm ci` in `app/` too.
- App: `cd app && npm ci && npm run build && npx playwright test`. One file: `npx playwright test tests/week.spec.ts`.
- App tests use a server already on port 4173 as it is: rebuild first, or you test the old build.
- The app browser tests overwrite `app/tests/__screenshots__/` and write `app/notfiled.png`. Restore them unless the change is meant to update them.
- If the installed Chromium doesn't match the pinned Playwright, make a folder of symlinks under the expected build number and point `PLAYWRIGHT_BROWSERS_PATH` at it. Don't change the pinned version.

## Shipping
- Merging to `main` is the release: `app/` and `shared/` deploy the site, `worker/` and `shared/` deploy the Worker. Never deploy by hand.
- Merge a pull request only when `typecheck-and-rules`, `portal-sim` and `app` have finished and passed. The deploy workflows don't wait for them.
- `worker/scripts/deploy-guard.mjs` waits for a submission in progress, because a deploy kills it. Never bypass it.
- Commit explicit paths, never `git add -A`.

## Traps
- An approved report files a real city case, and a `pending` report in production enters the queue within a minute. Reject test reports.
- Portal drafts can't be deleted. A retry must resume the existing draft, never start a new one.
- Go easy on the city's portal: conservative rates, no crawling.
- Tests must not depend on today's date or a live service: pin the clock (`vi.setSystemTime`, `page.clock.setFixedTime`) and stub `fetch`.
- License plates and personal names in city answers stay out of the public API.
- New app text goes in both `strings.en.json` and `strings.es.json`.
- `rentstab/` is shelved. `PLAN.md` is partly out of date; its open boxes are not a to-do list.
