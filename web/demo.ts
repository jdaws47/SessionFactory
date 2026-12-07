/**
 * A made-up floor for snapshots (every zone in use, both kinds of jam). No real sessions. `change` edits the crates
 * before they are placed (to archive one, or bring one back).
 */
import { assignPlacements } from '../src/server/placement';
import type { CrateView } from '../src/shared/types';

export const DEMO_NOW = 1_800_000_000_000;
const MIN = 60_000;

export function demoCrates(change: (c: CrateView) => CrateView = (c) => c): CrateView[] {
  let n = 0;
  const crate = (label: string, zone: CrateView['zone'], over: Partial<CrateView> = {}): CrateView => {
    const id = `snap-${n++}`;
    const since = DEMO_NOW - (n + 1) * 7 * MIN;
    return { id, sessionIds: [id], cwd: '/clean-room', repo: 'clean-room', label, labelSource: 'auto', zone, zoneSince: since, turns: 3, startedAt: since - 30 * MIN, updatedAt: since, archived: false, archiveCount: 0, reactivationCount: 0, ...over };
  };
  const crates: CrateView[] = [
    crate('new session', 'intake'),
    crate('TF-735 warm runners', 'working', { jiraKey: 'TF-735', lastTool: 'Bash' }),
    crate('belt physics', 'working', { lastTool: 'Edit' }),
    crate('PORT-10675 merge', 'alert', { jiraKey: 'PORT-10675', alertReason: 'permission prompt' }),
    crate('axon review', 'alert', { alertReason: 'asked a question', asked: true }),
    crate('dicomweb v2', 'working', { lastTool: 'Read' }),
    crate('BIOBK-961 OOM', 'dock', { jiraKey: 'BIOBK-961' }),
    crate('qc viewer', 'dock'),
    crate('cohort orbital', 'dock'),
    crate('scheduler pin', 'dock'),
    crate('old spike', 'storage'),
    crate('wado rerun', 'storage'),
    crate('site data query', 'storage'),
    crate('shipped thing', 'dock', { archived: true, archivedAt: DEMO_NOW - MIN }),
  ];
  const changed = crates.map(change);
  const placed = assignPlacements(changed, DEMO_NOW);
  return changed.map((c) => ({ ...c, placement: placed.get(c.id) }));
}
