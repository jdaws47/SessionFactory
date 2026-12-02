import fs from 'node:fs';
import path from 'node:path';
import { type Crate, turnAsked, type UserFlag } from '../shared/types';

/** One of your calls on a finished turn that disagreed with the factory's, with the message it was about. */
export interface FlagCall {
  at: number;
  crateId: string;
  label: string;
  /** What the factory made of the turn's closing message. */
  factory: UserFlag;
  /** What you said instead. */
  you: UserFlag;
  /** How Claude's message ended. */
  ending?: string;
}

/** Changing a call back sooner than this, before your next prompt, means it was a slip: its record is dropped. */
const ACCIDENT_MS = 60_000;

/**
 * A local list of your flag calls (data/flag-calls.json), kept to learn the factory's question check from later.
 * Only calls that disagree with the factory are stored (setting it back to the factory's view just drops your call).
 */
export class FlagLog {
  private calls: FlagCall[];

  constructor(private readonly file: string) {
    this.calls = FlagLog.load(file);
  }

  /** The calls kept so far. A file that no longer reads (a hand edit gone wrong) is set aside, never overwritten. */
  private static load(file: string): FlagCall[] {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return [];
    }
    try {
      const calls: unknown = JSON.parse(text);
      if (Array.isArray(calls)) return calls as FlagCall[];
    } catch {
      // set aside below
    }
    fs.renameSync(file, `${file}.bad-${Date.now()}`);
    return [];
  }

  all(): FlagCall[] {
    return this.calls;
  }

  /** Notes a call you just made on a crate (before it is applied): a new call, or your call dropped (null). */
  record(crate: Crate, flag: UserFlag | null, now: number): void {
    if (flag === null) {
      // Your flag still stands, so there has been no prompt since: put back within a minute, it was an accident.
      if (!crate.flag) return;
      let i = this.calls.length - 1;
      while (i >= 0 && !(this.calls[i].crateId === crate.id && this.calls[i].you === crate.flag)) i--;
      if (i < 0 || now - this.calls[i].at >= ACCIDENT_MS) return;
      this.calls.splice(i, 1);
    } else {
      const factory: UserFlag = turnAsked(crate) ? 'waiting' : 'not waiting';
      // A call that agrees with the factory has nothing to teach it.
      if (flag === factory) return;
      this.calls.push({ at: now, crateId: crate.id, label: crate.label, factory, you: flag, ending: crate.ending });
    }
    this.save();
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(this.calls, null, 2)}\n`);
    fs.renameSync(tmp, this.file);
  }
}
