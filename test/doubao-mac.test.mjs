import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LOCAL_MISSING,
  LOCAL_SHAPE,
  localReaderFor,
  readDoubaoMacAccount,
} from '../lib/local.js';
import { accountCapabilityOf } from '../lib/accounts.js';

function withTemp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-usage-doubao-mac-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('doubao-mac is registered as a local capability and reader', () => {
  assert.ok(localReaderFor('doubao-mac') !== null);
  const cap = accountCapabilityOf('doubao-mac');
  assert.equal(cap?.id, 'doubao-mac');
  assert.equal(cap?.kind, 'local');
});

test('readDoubaoMacAccount parses quota snapshot and sums usedToday/used7d from ledger', () => {
  withTemp((dir) => {
    const quotaFile = join(dir, 'quota.json');
    const ledgerFile = join(dir, 'ledger.json');
    const now = Date.now();
    writeFileSync(quotaFile, JSON.stringify({
      ok: true,
      source: 'dsh-connect-doubao-mac',
      plan: '标准套餐',
      available: 4500,
      fetchedAt: now,
      windows: [
        { name: '套餐额度', total: 9000, used: 4500, remaining: 4500, resetAt: now + 86400_000 },
      ],
    }));
    writeFileSync(ledgerFile, JSON.stringify({
      updatedAt: now,
      entries: [
        { id: '1', at: now - 1000, points: 12 },
        { id: '2', at: now - 3 * 86400_000, points: 25 },
        { id: '3', at: now - 10 * 86400_000, points: 999 },
        { id: '4', at: now - 500, points: null },
      ],
    }));
    const res = readDoubaoMacAccount({
      DOUBAO_MAC_QUOTA_FILE: quotaFile,
      DOUBAO_MAC_LEDGER_FILE: ledgerFile,
    });
    assert.equal(res.ok, true);
    assert.equal(res.local.source, 'doubao-mac');
    assert.equal(res.local.unit, 'credits');
    assert.equal(res.local.remaining, 4500);
    assert.equal(res.local.total, 9000);
    assert.equal(res.local.used, 4500);
    assert.equal(res.local.usedToday, 12);
    assert.equal(res.local.used7d, 37);
    assert.equal(res.local.plan, '标准套餐');
    assert.equal(res.local.windows.length, 1);
  });
});

test('readDoubaoMacAccount handles missing and corrupt files cleanly', () => {
  withTemp((dir) => {
    const missing = readDoubaoMacAccount({
      DOUBAO_MAC_QUOTA_FILE: join(dir, 'nope.json'),
      DOUBAO_MAC_LEDGER_FILE: join(dir, 'nope-ledger.json'),
    });
    assert.deepEqual(missing, { ok: false, code: LOCAL_MISSING });

    const corruptFile = join(dir, 'bad.json');
    writeFileSync(corruptFile, '{not json');
    const corrupt = readDoubaoMacAccount({ DOUBAO_MAC_QUOTA_FILE: corruptFile });
    assert.deepEqual(corrupt, { ok: false, code: LOCAL_SHAPE });
  });
});
