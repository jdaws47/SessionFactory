import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { FlagLog } from '../src/server/flaglog';
import type { Crate } from '../src/shared/types';

const TMP = path.join(import.meta.dirname, '.tmp', 'flaglog');
const FILE = path.join(TMP, 'flag-calls.json');
const MINUTE = 60_000;

function crate(over: Partial<Crate> = {}): Crate {
  return {
    id: 'c1',
    sessionIds: ['s1'],
    cwd: '/cr',
    repo: 'cr',
    label: 'TF-1',
    labelSource: 'auto',
    zone: 'dock',
    zoneSince: 0,
    turns: 3,
    startedAt: 0,
    updatedAt: 0,
    archived: false,
    archiveCount: 0,
    reactivationCount: 0,
    asked: false,
    ending: 'Fixed it.\n\nShould I open the PR too?',
    ...over,
  };
}

beforeEach(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
});

describe('your flag calls', () => {
  it('records each call with what the factory said, what you said and how the message ended, and keeps them', () => {
    new FlagLog(FILE).record(crate(), 'waiting', 1000);
    const calls = new FlagLog(FILE).all();
    expect(calls).toEqual([{ at: 1000, crateId: 'c1', label: 'TF-1', factory: 'not waiting', you: 'waiting', ending: 'Fixed it.\n\nShould I open the PR too?' }]);
  });

  it('a call that agrees with the factory is not kept, whoever sends it', () => {
    const log = new FlagLog(FILE);
    log.record(crate(), 'not waiting', 1000);
    log.record(crate({ zone: 'alert', alertReason: 'asked a question', asked: true }), 'waiting', 2000);
    expect(log.all()).toEqual([]);
    expect(fs.existsSync(FILE)).toBe(false);
  });

  it('a file that no longer reads is set aside, not wiped by the next call', () => {
    fs.writeFileSync(FILE, '[{"at": 1000, oops');
    const log = new FlagLog(FILE);
    expect(log.all()).toEqual([]);
    log.record(crate(), 'waiting', 2000);
    const aside = fs.readdirSync(TMP).filter((f) => f.startsWith('flag-calls.json.bad-'));
    expect(aside).toHaveLength(1);
    expect(fs.readFileSync(path.join(TMP, aside[0]), 'utf8')).toBe('[{"at": 1000, oops');
    expect(new FlagLog(FILE).all()).toHaveLength(1);
  });

  it('a call changed back within a minute, before your next prompt, was an accident: its record goes', () => {
    const log = new FlagLog(FILE);
    log.record(crate(), 'waiting', 1000);
    // Your flag still stands (a prompt would have cleared it), and you put it back as the factory had it.
    log.record(crate({ flag: 'waiting' }), null, 1000 + MINUTE - 1);
    expect(log.all()).toEqual([]);
    expect(new FlagLog(FILE).all()).toEqual([]);
  });

  it('a call changed back after a minute is kept', () => {
    const log = new FlagLog(FILE);
    log.record(crate(), 'waiting', 1000);
    log.record(crate({ flag: 'waiting' }), null, 1000 + MINUTE + 1);
    expect(log.all()).toHaveLength(1);
  });

  it('after your next prompt a new call is a new record; the earlier one stays', () => {
    const log = new FlagLog(FILE);
    log.record(crate({ zone: 'alert', alertReason: 'asked a question', asked: true }), 'not waiting', 1000);
    // The prompt cleared your flag; the next turn's call is its own.
    log.record(crate({ turns: 4 }), 'waiting', 2000);
    expect(log.all().map((c) => [c.factory, c.you])).toEqual([
      ['waiting', 'not waiting'],
      ['not waiting', 'waiting'],
    ]);
  });
});
