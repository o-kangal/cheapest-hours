# Deploying Cheapest Hours

wrangler runs through `npx` at the version pinned in `.github/workflows/deploy.yml`, so the deploy works the same whether or not the project has a `package.json`.

CI builds the site with `pnpm run build` and deploys `dist/` to the Cloudflare Pages project `cheapest-hours` (https://cheapest-hours.pages.dev) once every check has passed on `main` (`.github/workflows/deploy.yml`, called from `ci.yml`). Only `main`'s newest commit is deployed, so an older run cannot roll the site back. A deploy can also be started by hand from the Actions tab ("Deploy", *Run workflow*); it refuses a commit whose CI has not passed.

After uploading, `scripts/check-live.mjs` fetches the live page and fails unless it is byte-for-byte the built one: Cloudflare features such as email obfuscation, Rocket Loader or Web Analytics rewrite pages and inject scripts. Turn those off for the zone (or add the page they break to the check's list after review).

## One-time setup

1. `dist/` holds only what is published, with `index.html` at its top. The deploy refuses dotfiles, source maps and `node_modules` in it. Add every page the site has to `PAGES` in `scripts/check-live.mjs`.
2. Create a Cloudflare API token with only **Account → Cloudflare Pages → Edit**.
3. Add the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`: `gh secret set CLOUDFLARE_API_TOKEN` (it prompts, so the value stays out of the shell history).
4. The first deploy creates the Direct Upload project `cheapest-hours`. Attach the custom domain in the Cloudflare dashboard (Pages → `cheapest-hours` → Custom domains).
5. If the site was deployed by Cloudflare's Git integration before, move the custom domain over and turn off that project's automatic deployments, so only CI deploys.

## Price store (Workers KV)

`/api/prices` keeps each day with prices in a Workers KV namespace bound as `PRICES`, so every Cloudflare location can answer from it instead of asking Energy-Charts (SPEC §4.7). The binding lives in the Pages project settings, not in a `wrangler.toml`, so the deploy token keeps only its Pages permission. Without the binding the proxy still works, with the per-location edge cache alone.

1. In the Cloudflare dashboard, open **Storage & databases → Workers KV** and create a namespace named `cheapest-hours-prices`.
2. Open **Workers & Pages → `cheapest-hours` → Settings → Bindings**, add a **KV namespace** binding with the variable name `PRICES` and the namespace above, for the production environment.
3. A binding applies from the next deployment: run the "Deploy" workflow by hand, or merge to `main`.
4. Check it: after a visit, **Workers KV → `cheapest-hours-prices`** lists keys like `prices:2026-12-04`.

`pnpm run dev:full` gives the local server an in-memory `PRICES` namespace (`--kv PRICES`).

## Headers

Security and cache headers live in a `_headers` file at the top of `dist/` (with Vite, put it in `public/` so the build copies it). A strict starting point:

```
/*
  Content-Security-Policy: default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()

/assets/*
  Cache-Control: public, max-age=31536000, immutable
```

Check them on the live site with `curl -sI https://cheapest-hours.pages.dev/`.
