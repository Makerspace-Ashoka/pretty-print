# Pretty Print

A web portal for a university makerspace's 3D printers. Members upload models and an admin reviews them. Admins and makers arrange copies on plates, slice them and send them to the printers. The printers are Bambu Lab (H2C, P2S) over LAN MQTT/FTPS, Vorons and Enders on Klipper/Moonraker, Prusa over PrusaLink, and a Snapmaker U1.

## Layout
- `app/`: the site and its API. Vite + React 19 + Tailwind v4 + TanStack Query on the client; Hono + Drizzle + Postgres on the server; vitest.
  - `src/client`: pages in `pages/`, shared components in `ui/`, API hooks in `lib/api.ts`.
  - `src/server`: routes in `routes/`, printer links in `bambu/` and `links/`, schema in `db/schema.ts`.
  - `src/shared`: types and logic used on both sides. Migrations are in `drizzle/`, tests in `test/`.
- `slicer/`: the slicing service (Bambu Studio CLI and OrcaSlicer CLI), x86 only, emulated on ARM.
- `presets/`: user slicer presets. `docs/klipper/`: the Klipper macros the Vorons run. `deploy/`: how the server deploys itself.
- `docker-compose.yml` runs the whole stack. `SECURITY.md` lists every env setting.

## Commands (in `app/`)
- `npx tsc --noEmit` checks the client types, and `npx tsc --noEmit -p tsconfig.server.json` the server types.
- `npx vitest run` runs the tests. DB tests (`*.db.test.ts`) run only with `TEST_DATABASE_URL` set (use a throwaway Postgres); otherwise they are skipped, not passed.
- `npx drizzle-kit generate --name <what>` makes a migration. Migrations run on start.
- There is no Prettier config, and the code runs to about 200 columns. Never run Prettier over whole files (it rewraps to 80). Match the surrounding style by hand.

## How we work
- Commit often, with conventional commits (`feat(scope):`, `fix(scope):`, `chore:`, …) and **no Co-Authored-By or other attribution lines**. Push to `main`.
- A push to `main` is deployed automatically (see `deploy/README.md`), so push only finished, checked work.
- Don't rebuild the local Docker stack after a task; the user does that. Rebuild only when the work itself needs it.
- Agents are in `.claude/agents/`:
  - `ui-designer` (Opus, high effort) for screens and components.
  - `logic-builder` (Sonnet, medium effort) for server, data, wiring and tests.
  - `scout` (Haiku) for read-only lookups.
- For parallel work: fix the shared types first, give each agent the files it owns, review every diff, then commit in the main session.
- When the user asks for something to be studied or learnt, take it in quietly. Don't write pages about it.

## Look and feel
- "Marker world with pixel critters": marker-ink outlines, a vivid marker palette, dotted paper, doodle icons and scenes, stepped `px` corners and wobbly radii. It should stay professional, because it is for a makerspace.
- Type: `font-hand` (Shantell Sans) only for titles and big numbers, Figtree for reading text, `font-mono` for codes. Codes (U-, M-, J-, P-) are never set in a decorative face.
- Every person has a pixel creature grown from their id. Their own "buddy" walks the page. There is only ever one moving copy, and it never blocks controls.
- Toasts sit top-centre, and only for failures, refusals and surprises: never for something you can see happen.
- No lines explaining internal bookkeeping. Say what happened and what to do.
- Risky actions are red and ask in a popup first. Keep buttons few. A quantity box starts at 1.

## Roles
- **member**: uploads prints for review (the Print page).
- **maker**: lands on the Slicer and builds, slices and sends their own plates without review. Makers reach only their own plates and parts.
- **admin**: everything.
- Roles are given in Zitadel only (project roles `admin` and `maker`) and apply at the next sign-in. The app never changes roles. The test sign-in (no Zitadel env) keeps its seeded accounts' roles.

## Product rules
- **Prints (jobs)**:
  - A print is several parts (files), each with its own quantity, material and colour.
  - Every new print starts **In review**. An admin approves it into the queue, rejects single files (the owner sees an optional reason), or rejects the whole print.
  - Owners **cancel** a print; the screens say "Cancelled".
  - Owners cancel single files, and admins reject files or whole prints, even after approval. Only copies that are printing or printed block this. Use `takeOffPlates()` for any path that takes copies off plates.
  - Members are never told whether a print is on a plate.
- **All prints tabs**, in this order: In review, Rejected, In queue, Printing, Completed, All.
- **Plates**:
  - The builder has Save (a draft, "Not sliced"), Slice, and Send to print.
  - Names start "Untitled"; a name already taken gets " (1)", " (2)" and so on.
  - Reprinted copies beyond what was asked are "extra" and never count towards the job.
  - A stopped print puts its plate back to **ready** (`stoppedPlate()`). Only an error the printer reports fails it.
- **Who did what**: the plate's maker, its editors and whoever sent it are kept apart. A print restarted on the printer itself has no sender ("On the printer"). Never fill an unknown sender with the maker or the last sender.
- **Filament**:
  - One kind of filament per nozzle, side or toolhead is a hard rule (an H2C's right side and its rack count as one).
  - Several colours of one kind are allowed, the P2S with its AMS included.
  - Each filament gets its own `filament_colour`, or the Bambu CLI merges them and fails.
- **Filament profiles**: eSUN profiles for every spool, whatever the brand, with names that carry no "@printer" suffix. Custom colours keep their names.
- **Filament limits**:
  - Members have a gram limit: `FILAMENT_QUOTA_GRAMS` (120 by default), or an admin's own number for that person, or removed for one person.
  - Makers and admins have none.
  - A print counts from upload. Rejected or cancelled files count only copies already printed, and extras never count. Nothing is ever blocked: the balance can go negative.
  - The bar shows only on All prints, in the job drawer, and at the top of a member's Print page.
- **Mirroring** is a negative x scale in the object's matrix, because neither CLI has a mirror flag. Code that reads scale must allow a negative x.
- **Skip objects**: Bambu label ids come from the G-code ("unique label id"), never from `plate_N.json`.
- **Klipper printers**:
  - A Voron 2.4's Z max of 310 is real. Fix the slicer side, never Klipper's `position_max`.
  - On a Voron the toolhead moves in Z, so controls say "Z axis", never "Bed".
  - Never restart Klipper while it is printing: check `print_stats.state` first.
  - Ask before physically moving a printer someone may be using.

## Security
- Admin-only routes use `adminOnly`, and anyone not allowed gets a **404**, never a 403.
- Keep the maker checks (`slicerOnly` and `need()` in the plates routes, `makerMay` in the printers routes).
- Validate every body with zod `.strict()` through `body()`, and check ownership.
- Printer secrets are sealed in the DB and never reach clients or logs.
- Request strings never go into G-code, file paths, shell commands or MQTT.
- Errors shown to people are short and human; the details go to the log.
- Client: no `dangerouslySetInnerHTML`, same-origin fetches only, nothing that breaks the self-only CSP.
- The repo is public: never commit addresses, passwords, tokens or other details about the servers or the network.
