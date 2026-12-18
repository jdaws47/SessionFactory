# Session Factory

A factory floor for your Claude Code sessions. Each session started in `clean-room/` is a crate:

| Zone | Means |
|---|---|
| Intake | Session started, no prompt yet |
| Assembly hall | Claude is working (the machine shows the current tool) |
| Jammed assembler **!** | Permission prompt or a question for you: the crate stays in its machine, the gears strain and stop, and a hazard frame and alert badge appear |
| Loading dock | Turn finished; waiting for your next prompt (oldest at the front) |
| Storage | Session ended; stays until you archive it, however long (only a linked ticket going to Done tags it "SHIP?") |
| Freight → Warehouse | Archived. A crane drops the crate into the pneumatic tube, which shoots it to the warehouse page (to the right of the factory), where a crane on two tracks catches it and stacks it |

Only **Archive** removes a crate from the floor.

**Warehouse page:** click the freight station, use **Warehouse →**, or scroll sideways to pan right to the warehouse: a field of crate stacks under a crane that runs on tracks. Click a stack for its crates (Resume, Bring back, New session); the toolbar searches (non-matching crates fade), and **List view** shows everything on shelves. Bringing a crate back sends it home through the tube.

The 🔕/🔔 button in the top bar turns on a chime when an assembler jams; if the tab is in the background you also get a desktop notification, and clicking it opens that crate. The top bar also counts finished turns today.

## Run

```bash
npm install
npm start            # http://127.0.0.1:4477
```

## Terminals

Click a crate to open its session in a terminal popup (⤢ for full screen; ✕ only detaches, and the session keeps running). This works for **factory terminals**, which are sessions started from **+ New session** or the hopper on the floor.

Every factory terminal opens in `clean-room/`, runs `scrub-in`, then `claude`, and closes itself when Claude exits. They run on a private tmux server (socket `run/tmux.sock`) that starts with the first factory terminal and exits with the last one, so they survive closing the browser or restarting the app.

Sessions you start in an ordinary terminal still show up on the floor, but there's nothing to attach to. Once one ends, **Resume in a factory terminal** brings it back with full context.

The Warehouse can **Resume** an archived session or start a **New session, same label**, primed with how the last one finished.

In the terminal, Shift+drag selects text; tmux has the mouse otherwise.

## Jira

If the server starts in a shell that has run `scrub-in` (so the `JIRA_*` variables are set), **+ New session** and the hopper list your unresolved assigned tickets. **Start** opens a factory terminal primed with the ticket, and its crate carries the key. Every 5 minutes the server reads ticket statuses (read-only, through `.claude/skills/vida-jira/atlassian_cli.py`):

- A ticket that's resolved puts a **SHIP?** tag on its crate. It never archives anything.
- An archived crate whose ticket moves (reopened, back in progress…) lights up in the Warehouse and the "Returned" inbox. You decide whether to bring it back.

## Older sessions

On startup the server reads `~/.claude/projects` and puts every past session that ran inside clean-room into the Warehouse as an archived crate, named by its session name or Jira key, so you can resume it. Use **Import older sessions** in the Warehouse to rescan. It keeps only metadata (session id, name, dates, directory, Jira key); conversation text is never stored. Sessions active in the last 30 minutes are left to the hooks.

## How it sees your sessions

Observe-only hooks in `clean-room/.claude/settings.local.json` run `hooks/emit-event`. The script writes each hook event into `data/events/` and exits 0 without printing anything. Apart from reading `~/.claude/projects` for older sessions, the app reads and writes nothing outside `clean-room/`.

```bash
npm run hooks -- status
npm run hooks -- remove   # restore settings.local.json exactly as it was
npm run hooks -- install
```

Sessions started before the hooks were installed show up after a restart.

## Art sources

Where the floor's models and sprites come from. Each one's licence travels with it in the repo.

| Asset | Source | Licence | In the repo | Used for |
|---|---|---|---|---|
| Factory Kit 3.0 by Kenney | [kenney.nl/assets/factory-kit](https://kenney.nl/assets/factory-kit) | CC0 ([License.txt](web/assets/factory-kit/License.txt)) | `web/assets/factory-kit/`, the whole kit, unchanged | The 3D floor: belts, machines, hopper, cranes, walls, freight tube, crates. `MODEL_NAMES` in `web/models.ts` lists the models in use |
| Space Kit 1.0 by Kenney | [opengameart.org/content/space-kit](https://opengameart.org/content/space-kit) | CC0 ([License.txt](web/assets/space-kit/License.txt)) | `web/assets/space-kit/`, the whole kit, unchanged | The planet round the factory: rocks, glowing ore, craters, a meteor and bones, recoloured by material. `SPACE_NAMES` in `web/models.ts` lists the models in use |

The 3D view is rendered with [three.js](https://threejs.org) (MIT). Labels, badges and signs on top are drawn in code, with no image assets.

## Known limits

- After you approve a permission prompt, the assembler stays jammed until that tool finishes, because Claude Code has no "permission granted" hook.
