# HyperFamily console (theme)

This directory builds the application that now runs at `/`. The previous
interface is built by the repository root and shipped at `/legacy`.

Independent React 19 + Vite 7 + Tailwind CSS 4 shell built from the
[Tailwind Admin free dashboard template](https://github.com/Tailwind-Admin/free-tailwind-admin-dashboard-template)
(MIT), re-styled for HyperFamily. It is **not** part of the production build.

## Why it is isolated

- Own `package.json`, `tsconfig.json`, `vite.config.ts` and `node_modules`.
  Installing here never touches the root dependencies, and the root
  `npm run build` / `npm test` keep building the shipping app unchanged.
- The production app (React 18, Vite 6, hand-written CSS) stays byte-identical
  until the theme is approved and merged on purpose.

## Where it runs

| Situation | URL | Data |
| --- | --- | --- |
| Installed app on Windows | `http://127.0.0.1:4317/` | live, same origin, sign in as usual |
| Previous interface | `http://127.0.0.1:4317/legacy/` | live, unchanged |
| Developer machine with the repo | `npm run theme:dev` → `http://localhost:5273` | live through the dev proxy |
| No Node, no service | open `preview/theme-preview.html` | clearly labelled demo data |

The release workflow builds this directory into one self-contained `index.html`
and stages it as `wwwroot/index.html`; the old build is staged as
`wwwroot/legacy/`. Both are served by the existing static handler.

## Run it

```bash
cd theme
npm install
npm run dev      # http://localhost:5273, proxies /api to the local service on 4317
npm run build    # type-check + static build into theme/dist
```

Sign in with the same credentials as the current application. Without a
reachable backend the dashboard renders a clearly labelled demo dataset; it is
never presented as live data.

## What is built

| Piece | Status |
| --- | --- |
| Dark-first token system with light mode | done |
| shadcn/ui-style primitives (button, card, badge, table, tabs, dialog, dropdown, select, switch, tooltip, progress, avatar, input, label, skeleton, separator) | done |
| Collapsible grouped sidebar + header (search, theme switch, notifications, account menu) | done |
| Dashboard: 4 × 25% statistics, probe + policy side by side, branch panel showing 8 cards without page scroll | done |
| Sign-in gate against the real `/api/v1/auth` endpoints, returns on any 401 | done |
| Cameras page reading NVR channels over Hikvision ISAPI | done |
| Branches, Devices, Monitoring, Reports, Settings pages | next |

## Mapping notes

The service returns `snake_case` rows (`branch_name`, `management_ip`,
`device_type`, `device_count`, …). The theme maps them once in `src/lib/api.ts`
so components only see camelCase domain types. No backend change is required.

## Licence

Template code is MIT; keep `LICENSE-TEMPLATE.md` with the theme sources.
