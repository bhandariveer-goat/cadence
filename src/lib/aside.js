// Weeks set aside in this browser, so that leaving one never means losing it.
//
// Two things put a week here (panel/core.js):
//
//   signout  Someone without an account signed out. A guest's week can only be
//            opened with the session in this browser, and a name-only week is
//            nowhere else at all, so it is kept whole, chats included, and the
//            start screen offers it back. It never runs out.
//   choice   Two plans met and the person kept the other one. The one not kept
//            waits here for 30 days, under Account > Manage account, in case
//            that was a mistake.
//
// It is in this browser's storage only, beside the plan, and is never sent
// anywhere. Deleting an account or a guest's data removes what it set aside.

const KEY = 'cadence.aside.v1';
const HAS_CHROME = typeof chrome !== 'undefined' && !!chrome.storage?.local;
const DAY = 86400000;
const KEPT_CHOICE = 30 * DAY;
const MOST = { signout: 10, choice: 3 };

/** Everything set aside, newest first. Anything that is not a week, or a
    choice older than 30 days, is left out. */
export async function asides(now = Date.now()) {
  let raw = null;
  try { raw = HAS_CHROME ? (await chrome.storage.local.get(KEY))[KEY] : JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { raw = null; }
  return (Array.isArray(raw) ? raw : [])
    .filter((x) => x && typeof x === 'object' && x.id && x.state && typeof x.state === 'object' && MOST[x.why])
    .filter((x) => x.why === 'signout' || now - +new Date(x.at) < KEPT_CHOICE)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

// Throws when the browser will not store it (full, or refused): whoever asked
// must then not go on to erase the week it was about to set aside.
async function write(list) {
  if (!list.length) {
    if (HAS_CHROME) await chrome.storage.local.remove(KEY); else localStorage.removeItem(KEY);
    return;
  }
  if (HAS_CHROME) await chrome.storage.local.set({ [KEY]: list });
  else localStorage.setItem(KEY, JSON.stringify(list));
}

/** How much is in a plan, for saying which week this is. */
export const holds = (state) => ({
  assignments: Object.values(state?.tasks || {}).filter((t) => t && t.status !== 'done').length,
  activities: (state?.commitments || []).filter((c) => c && !c.archived).length
});

/**
 * Sets a week aside and returns its id. One account's week replaces the one it
 * set aside before for the same reason, so signing out twice keeps the latest.
 */
export async function setAside({ why, state, chats = null, now = new Date() }) {
  const account = state.account || {};
  const owner = account.id || null;
  const entry = {
    id: crypto.randomUUID(), at: now.toISOString(), why, mode: account.mode || 'none', owner,
    name: String(account.name || state.profile?.name || ''), holds: holds(state), state: structuredClone(state), chats
  };
  const others = (await asides(+now)).filter((x) => !(x.why === why && owner && x.owner === owner && why === 'signout'));
  const same = others.filter((x) => x.why === why).slice(0, MOST[why] - 1);
  await write([entry, ...others.filter((x) => x.why !== why || same.includes(x))]);
  return entry.id;
}

/** Takes one out for good: it was opened again, or the person removed it. Returns it, or null. */
export async function takeAside(id) {
  const all = await asides();
  const found = all.find((x) => x.id === id) || null;
  if (found) await write(all.filter((x) => x.id !== id));
  return found;
}

/** Removes everything one account set aside (deleted, or signed out of on a browser others use). */
export async function dropAsides(owner, why = null) {
  if (!owner) return;
  const all = await asides();
  const left = all.filter((x) => x.owner !== owner || (why && x.why !== why));
  if (left.length !== all.length) await write(left);
}
