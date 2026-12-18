# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Session Factory is a personal, local-only web app that shows every Claude Code session running in `clean-room/` as a crate on a factory floor. Crates ride conveyors between zones as the session's state changes. It is a TypeScript Node backend (`ws` for push, plain `http`) and a Vite-built vanilla-TS front end that draws the floor in 3D (three.js, Kenney's Factory Kit, orthographic isometric camera) with a flat 2D canvas for labels on top. It is not part of the VIDA platform and is never deployed.

## Commands

```bash
# Install
npm install                      # .npmrc sets legacy-peer-deps (npm 10 peer-resolution bug)

# Run locally (builds the front end, then serves http://127.0.0.1:4477)
npm start

# Run in the background, detached from any terminal (pid and log in run/; terminals live on in tmux)
bin/factory start [--quiet] | stop | restart | status | logs

# Dev: backend with reload + Vite dev server (http://127.0.0.1:5173, proxies /api and /ws)
npm run dev:server
npm run dev:web

# Test / typecheck
npm test
npm run typecheck

# Observe-only hooks in clean-room/.claude/settings.local.json
npm run hooks -- status | install | remove
```

Environment: `SF_PORT` (default 4477), `SF_DATA_DIR` (default `./data`), `SF_JIRA_PROJECTS` (default `PORT,TF,BIOBK,VIDA,DQI`).

## Architecture

```
hooks/emit-event      Observe-only hook: appends the hook JSON to data/events/, always exits 0, prints nothing
scripts/hooks.mjs     Install/remove the hooks block; remove restores settings.local.json byte-for-byte
bin/factory           Background server control: start/stop/restart/status/logs (setsid, pid + log in run/)
tmux.conf             Config for the private tmux server (socket run/tmux.sock)
src/shared/types.ts   Crate / state types shared by server and web
src/server/
  events.ts           Hook envelope -> FactoryEvent (drops transcript_path on purpose)
  machine.ts          Pure zone state machine: (crate, event) -> crate
  placement.ts        Pure placement: where every crate goes (area, spot, pile order, dock/intake order). The single source of truth
  labels.ts           Repo, Jira-key and label derivation; clean-room boundary check
  registry.ts         Persistent crate store (data/registry.json), session linking, archive, liveness
  flaglog.ts          Your waiting-on-you flag calls that disagree with the factory (data/flag-calls.json), to learn from
  ingest.ts           Drains data/events/ into the registry (fs.watch + polling)
  history.ts          Imports metadata of past clean-room sessions from ~/.claude/projects as archived crates
  jira.ts             Read-only Jira via the vida-jira CLI (assigned tickets, statuses); never writes
  terminals.ts        tmux bridge: start/kill factory terminals, attach via node-pty; claudeCommand() builds the scrub-in line
  http.ts             Localhost-only HTTP + websocket server (Host/Origin checked)
  main.ts             Wiring, REST routes, state broadcast
web/
  layout.ts           Fixed 1600x900 floor: areas and props
  scene.ts            Crate simulation (belts, piles, cranes, freight tube, warehouse, hopper drop); produces a SceneView, draws nothing
  piles.ts            The one stacking model, for every crane yard (storage, warehouse): a crate is in a pile from set-down
                      to lift-off and its level is its place in it. Cranes only lift off the top; a buried crate is dug out
                      (the ones on it go aside and come back), the same way in every yard
  world3d.ts          The 3D floor: Kit models placed from layout/belts and belts swept along their tracks, built once; crates
                      (turning with the belt under them), cranes, scrolling belt decks, end rollers, junction turntables and lights follow
                      the SceneView every frame. Floor px (x, y) -> world (x / S, height, y / S)
  models.ts           Loads the Kit models listed in MODEL_NAMES (assets/factory-kit) and the Space Kit rocks in SPACE_NAMES
                      (assets/space-kit, OBJ, recoloured by material name). Both whole kits are CC0, Kenney
  overlay.ts          Flat labels on the 2D canvas, pinned to 3D points through the camera: crate tags, badges, tool signs
  laid.ts             Which stretch of each belt is laid (not the ends hidden under a junction)
  paint.ts            Palette and canvas helpers for the overlay and UI, section and machine-mode naming
  demo.ts, snapshot.ts  Dev-only: a made-up floor and a page (vite dev: /snapshot.html?seconds=25) that renders it without the server
  belts.ts            One-way belt network: clockwise loop; one belt per zone (loop → zone → loop); every slot is on a
                      zone belt (dock/intake queues) or has its own in/out branch (assemblers, alert, storage). travel() routes.
                      Belts are one-way and never cross: they only meet at JUNCTIONS, found from the network (a belt
                      starting partway along another is a splitter, one ending partway along another is a merger).
                      Belts meeting at one point share one junction: the main belt plus up to two branches, one either side
  cells.ts            Belt interlocking: belts as cells, which cells conflict (crates on them would touch) and which are
                      safe to stop on. scene.ts claims cells for every move
  shapes.ts           Squircle helpers; the canvas never draws true circles or ovals
  terminal.ts         xterm.js terminal attached to /ws/term/:slot
  ui.ts               Top bar, crate window (terminal or info), new-session dialog, warehouse, returned inbox
  main.ts             Canvas loop, hit-testing, websocket subscription
```

Factory terminals: the server starts `tmux new-session -e SF_SLOT=<slot>` in clean-room and types `scrub-in; cd <clean-room> && claude`. Hooks carry `SF_SLOT`, so the session links to the crate pre-registered for that slot. The browser attaches through `/ws/term/:slot` (a node-pty running `tmux attach`).

State flow: Claude hook → `hooks/emit-event` → `data/events/*.json` → `EventIngestor` → `Registry.ingest` → `applyEvent` → websocket broadcast → `Scene.setCrates`.

Motion (belt-locked physics): a crate moves only at belt speed, carried by its belt. Every belt is cut into sections at
its junctions and nowhere else (turns stay within one belt, and no belt feeds straight into another); a section runs
while it carries a moving crate, and every section of the main loop always runs. A crate only moves into belt cells it holds, and it takes every cell up to the next
place it can stop without being in anyone's way, or none (railway-style interlocking, `cells.ts`). Cranes claim the
belt cell they set a crate down on, and only start a job they can finish. Nothing eases through or gives way on a
timer: when crates gridlock, fix the rule or the layout that let them.

Placement vs motion: the server decides where every crate goes (`placement.ts`, sent as `CrateView.placement`); the page only animates crates there and never picks a spot or an order. The loading dock too, with conveyors only: crates queue on a dead-ended entrance belt and only ever move up it; in the gap ahead of every spot a splitter sends a chute down to a return lane back to the loop, so any crate leaves down its own spot's chute. Crates resting in the way of one that arrived out of turn step aside: down their chutes, round the loop, and back in behind it. Only crane yards (storage, warehouse) pile crates up. On a belt a spot holds one crate: past an area's spots, crates take its places to wait (`ZoneNet.waits`, on the zone's own belt), then have no place (slot -1): they ride round the loop until one frees (new crates bound for intake wait in the hopper).

Zones: `intake` (started, no prompt yet) → `working` (prompt / tool use) → `alert` (permission prompt, question, elicitation) → `dock` (turn finished) → `storage` (session ended or process gone). Archived crates leave the floor for the Warehouse. On the floor, `alert` has no area of its own: the crate stays in its assembler, which is drawn jammed (`placement.areaOf`).

## Testing

Vitest, tests in `test/`. The state machine and registry are tested directly with events built by `test/helpers.ts`. The hook script is tested by running a copy of it under `test/.tmp/` (gitignored). Tests write only under `test/.tmp/`.

```bash
npm test
npx vitest run test/machine.test.ts
FUZZ=1 npx vitest run test/fuzz.test.ts   # long belt stress run (270 random floors, a few minutes); FROM/TO pick seeds
```

The floor stress harness (`test/floor.ts`, `runFloor()`) backs both the scene's stress tests and the fuzz: no gridlock, no overlaps, no jumps, every crate settled on its server spot, and every crate carried by its belt section. Rerun the fuzz after any belt, cell or layout change.

The 3D view has no unit tests; check it by eye on the snapshot page (`npx vite`, then `/snapshot.html?seconds=25`). To use another Kit model, add its name to `MODEL_NAMES`.

CI: `.github/workflows/test.yml` runs `npm ci`, the typecheck and the tests on every pull request (Node 22).

## Conventions

- JSDoc `/** */` for function docs; no comments that restate code.
- The front end has no framework: HTML strings with `esc()` for every interpolated value, and click handlers registered through `Ui.act()`.
- Keep `machine.ts` pure. Side effects (fs, timers, processes) live in `registry.ts`, `ingest.ts` and `main.ts`.

## Engineering Principles

- **Everything stays inside clean-room, except reading `~/.claude`.** `~/.claude` may be read when needed (e.g. `history.ts` imports metadata of past sessions) but never written. Nothing else outside `clean-room/` is read or written (`~/.bash_aliases` included). Imports keep metadata only, never conversation text.
- **Only Archive takes a crate off the floor.** Process exit and timeouts only move a crate to Storage; only a linked Jira ticket being resolved adds a "ready to ship" hint (time in Storage never does). Nothing deletes crates, except crates that only ever held headless `claude -p` runs (scrub-in's `/init`), which the history import drops.
- **The hooks are observe-only.** `emit-event` must never print, never exit non-zero, and never make a decision.
- **Never touch other Claude config.** The only allowed config change is the `hooks` key in `clean-room/.claude/settings.local.json`; any other change must be flagged to the user first.
- **Jira is read-only.** Only `search` through the vida-jira CLI; no transitions, comments or edits.
- **Localhost only.** Bind `127.0.0.1` and keep the Host/Origin checks in `http.ts`; the terminal websocket is a shell.
- **Claude only starts from clean-room, after scrub-in.** Every launch goes through `claudeCommand()`, and only on a user click.
- **Never auto-run scrub-in in tests or smoke checks.** It logs out of AWS SSO and switches repos to `main`; test the bridge with a harmless command instead.
