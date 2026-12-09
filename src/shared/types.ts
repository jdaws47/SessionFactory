/** Where a crate sits on the factory floor. */
export type Zone = 'intake' | 'working' | 'alert' | 'dock' | 'storage';

/** Where the server puts a crate. The page only animates crates into their placements; it never chooses one. */
export type PlacementArea = 'intake' | 'working' | 'dock' | 'storage' | 'warehouse';


export interface Placement {
  area: PlacementArea;
  /**
   * Spot in the area: assembler, queue position (0 = front of the dock/intake), storage spot, warehouse spot. Past the
   * area's spots, a place to wait on its belt (see ZoneNet.waits); -1 is no place yet: the crate rides round the loop
   * (or, new and bound for intake, waits in the hopper) until one frees.
   */
  slot: number;
  /** Place in the spot's pile, 0 = top (the crate put there last). */
  rank: number;
  /** How many crates share the spot. */
  pileSize: number;
  /** When the server put the crate on this spot: keeps spots sticky and orders piles. */
  since: number;
}

export type LabelSource = 'auto' | 'jira' | 'manual';

export interface JiraInfo {
  status?: string;
  resolved?: boolean;
  statusAtArchive?: string;
  checkedAt?: number;
}

/** Your call on a finished turn: the session is waiting on you, or it isn't. */
export type UserFlag = 'waiting' | 'not waiting';

/** Why a crate is waiting on you when it only needs your reply in plain text: drawn yellow, not red (blocked). */
export const AWAITING_REPLY = ['asked a question', 'flagged by you'];

/**
 * Whether a finished turn's closing message asked you something (the factory's own verdict, whatever your flag says).
 * Crates from before the verdict was kept show it by their alert, as long as you haven't flagged them.
 */
export function turnAsked(c: { asked?: boolean; flag?: UserFlag; zone: Zone; alertReason?: string }): boolean {
  return c.asked ?? (!c.flag && c.zone === 'alert' && c.alertReason === 'asked a question');
}

/** One tracked Claude Code session (or chain of sessions linked by /clear, resume or a factory terminal). */
export interface Crate {
  id: string;
  sessionIds: string[];
  /** Where the server has placed the crate (see placement.ts); the page animates it there. */
  placement?: Placement;
  /** Factory terminal slot (tmux session name) when the factory started this session. */
  slot?: string;
  pid?: number;
  cwd: string;
  repo: string;
  label: string;
  labelSource: LabelSource;
  jiraKey?: string;
  /** You unlinked the Jira ticket; don't detect one again. */
  jiraUnlinked?: boolean;
  title?: string;
  zone: Zone;
  zoneSince: number;
  alertReason?: string;
  /** Your own call on a finished turn, pinned until your next prompt (see machine.applyFlag). */
  flag?: UserFlag;
  /** Whether the last turn's closing message asked you something (its own verdict, whatever your flag says). */
  asked?: boolean;
  /** How that message ended (its last stretch, paragraphs kept), for your flag calls on it. */
  ending?: string;
  lastTool?: string;
  /** Set while a finished turn is paused on background work; the crate stays in a machine. */
  waitingOn?: string;
  firstPrompt?: string;
  lastPrompt?: string;
  lastMessage?: string;
  turns: number;
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
  archived: boolean;
  archivedAt?: number;
  archiveCount: number;
  reactivationCount: number;
  returned?: { reason: string; at: number };
  jira?: JiraInfo;
}

export interface CrateView extends Crate {
  /** Why the crate looks finished; a visual hint only, never acted on automatically. */
  readyToShip?: string;
  /** True when a live factory terminal is attached to this crate. */
  hasTerminal?: boolean;
}

export interface FactoryState {
  now: number;
  crates: CrateView[];
  cleanRoot: string;
  features: { terminals: boolean; jira: boolean; jiraHost?: string };
  stats: { turnsToday: number };
}

export interface JiraTicket {
  key: string;
  summary: string;
  status: string;
}

/** A ticket in the hopper, with the session already working on it if there is one. */
export interface HopperTicket extends JiraTicket {
  /** Live crate for this ticket (on the floor); the hopper hides these by default. */
  liveCrateId?: string;
  /** Most recent archived crate for this ticket, offered for Resume. */
  archivedCrateId?: string;
}

/** What the server pushes to the page over /ws. */
export type ServerMessage = { type: 'state'; state: FactoryState };

/** What the page sends over /ws/term/:slot: keystrokes ('i'), or the terminal's new size ('r'). */
export type TermFrame = { t: 'i'; d: string } | { t: 'r'; c: number; r: number };

/** Request bodies the page sends to the API (the server still treats them as untrusted), and the replies. */
export interface RenameRequest {
  name: string;
}
export interface ArchiveRequest {
  endSession?: boolean;
}
export interface FlagRequest {
  /** null clears your flag. */
  flag: UserFlag | null;
}
export interface LabelArchiveRequest {
  label: string;
}
export interface NewSessionRequest {
  label?: string;
  prompt?: string;
}
/** A factory terminal started for a crate (new session, continue, Jira start). */
export interface StartedReply {
  crateId: string;
  slot: string;
}
export interface ResumeReply {
  slot?: string;
}
export interface LabelArchiveReply {
  archived: number;
}
export interface ImportReply {
  added: number;
  scanned: number;
}
export interface HopperReply {
  tickets: HopperTicket[];
}
