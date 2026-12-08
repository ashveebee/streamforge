import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/*
 * Import first in a test that loads server modules touching the database, so
 * they open a throwaway SQLite file instead of ./data.
 */
const dir = mkdtempSync(path.join(tmpdir(), 'streamforge-test-'));
process.env.DATA_DIR = dir;
process.env.SESSION_SECRET ??= 'test-secret-test-secret-test-secret';
process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
