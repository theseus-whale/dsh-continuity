/**
 * Per-session rules and habits files.
 *
 * The session log remains the source of truth for what the model saw; these
 * files hold the user's own rules (hard) and habits (soft). They are read
 * every turn and seeded from the plugin's templates when a session has none
 * yet; the plugin itself never edits their content.
 *
 * Defaults: ~/.dsh/continuity/sessions/<id>/{rules,habits}.md.
 * DSH_CONTINUITY_HOME overrides the directory for tests and isolated profiles.
 */
import { join } from 'node:path';
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { continuityHome } from './folds-store.mjs';

export { continuityHome };

export function rulesFile(sessionId = null) {
  return sessionId === null ? join(continuityHome(), 'rules.md') : join(continuityHome(), 'sessions', String(sessionId), 'rules.md');
}

export function habitsFile(sessionId = null) {
  return sessionId === null ? join(continuityHome(), 'habits.md') : join(continuityHome(), 'sessions', String(sessionId), 'habits.md');
}

function templateFile(name) {
  return fileURLToPath(new URL(`../templates/${name}`, import.meta.url));
}

/** Seed a session's rules/habits from the plugin root template, never from another session. */
async function ensureSessionFile(sessionId, name) {
  const target = name === 'rules.md' ? rulesFile(sessionId) : habitsFile(sessionId);
  try {
    await readFile(target, 'utf8');
    return target;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  await mkdir(join(continuityHome(), 'sessions', String(sessionId)), { recursive: true });
  try {
    const source = templateFile(name);
    await copyFile(source, target);
  } catch {
    await writeFile(target, '', 'utf8');
  }
  return target;
}

/**
 * Read the user's rules file verbatim.
 * @returns {Promise<{ text: string, missing: boolean, path: string }>}
 */
export async function readRules(sessionId = null) {
  const path = sessionId === null ? rulesFile() : await ensureSessionFile(sessionId, 'rules.md');
  try {
    const text = await readFile(path, 'utf8');
    return { text, missing: false, path };
  } catch (error) {
    if (error?.code === 'ENOENT') return { text: '', missing: true, path };
    throw new Error(`continuity: cannot read ${path}: ${error?.message ?? error}`);
  }
}

/** Soft preferences: optional, same read-only contract as rules. */
export async function readHabits(sessionId = null) {
  const path = sessionId === null ? habitsFile() : await ensureSessionFile(sessionId, 'habits.md');
  try {
    const text = await readFile(path, 'utf8');
    return { text, missing: false, path };
  } catch (error) {
    if (error?.code === 'ENOENT') return { text: '', missing: true, path };
    throw new Error(`continuity: cannot read ${path}: ${error?.message ?? error}`);
  }
}
