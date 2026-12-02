# Theme workspace (isolated prototype)

Independent React 19 + Vite 7 + Tailwind CSS 4 shell built from the
[Tailwind Admin free dashboard template](https://github.com/Tailwind-Admin/free-tailwind-admin-dashboard-template)
(MIT), re-styled for HyperFamily. It is **not** part of the production build.

## Why it is isolated

- Own `package.json`, `tsconfig.json`, `vite.config.ts` and `node_modules`.
  Installing here never touches the root dependencies, and the root
  `npm run build` / `npm test` keep building the shipping app unchanged.
- The production app (React 18, Vite 6, hand-written CSS) stays byte-identical
  until the theme is approved and merged on purpose.

## Three ways to look at it

| Situation | How | Data |
| --- | --- | --- |
| Installed app on Windows, after an update | open `http://127.0.0.1:4317/theme/` | live, same origin, sign in with the usual credentials |
| Developer machine with the repo | `npm run theme:dev` then `http://localhost:5273` | live through the dev proxy |
| No Node, no service | open `preview/theme-preview.html` by double-click | clearly labelled demo data |

The `/theme/` route is published by the release workflow: it builds the
self-contained file and copies it into `wwwroot/theme/`, which the service
already serves statically. The shipping app at `/` is untouched.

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
| Sign-in gate against the real `/api/v1/auth` endpoints | done |
| Branches, Devices, Monitoring, Reports, Settings pages | next |

## Mapping notes

The service returns `snake_case` rows (`branch_name`, `management_ip`,
`device_type`, `device_count`, …). The theme maps them once in `src/lib/api.ts`
so components only see camelCase domain types. No backend change is required.

## Licence

Template code is MIT; keep `LICENSE-TEMPLATE.md` with the theme sources.
