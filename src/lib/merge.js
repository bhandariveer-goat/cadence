// Putting two plans together, for the one time two of them meet: someone who
// planned a week as a guest (or with only a name) signs in to an account that
// already holds a plan, and chooses to keep both (panel/views/signin.js).
//
// The account's plan is the base, and wins wherever the two disagree. What only
// this browser has is added to it. Nothing is doubled: the same thing in both is
// joined into one. "The same" is decided in two passes, the sure one first:
//
//   1. the same ID. A Canvas assignment has the same ID on every device,
//      whether it came from Canvas itself or from the calendar link.
//   2. for what people add by hand, the same description: an assignment with
//      the same title, class and due time; an activity with the same name, kind
//      and times; an event with the same title, start and end.
//
// Each item in the account joins with one item here at most, so two assignments
// that really are separate ("Reading log", twice on Friday) both survive. Doing it
// again with the result changes nothing, so a merge that was cut off part way
// can simply be run again.

const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const object = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const words = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
// A moment to the minute, so "...00Z" and "...00.000Z" are the same time.
const minute = (v) => { const t = +new Date(v || NaN); return Number.isFinite(t) ? String(Math.round(t / 60000)) : ''; };
const empty = (v) => v === null || v === undefined || v === '';

/** `a` with the gaps filled from `b`: a value `a` has is kept, even when `b` differs. */
function fill(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(object(b))) if (empty(out[k]) && !empty(v)) out[k] = v;
  return out;
}

// What makes two hand-made things the same (the second pass, above).
const taskKey = (t) => [words(t.title), words(t.courseName), minute(t.due)].join('|');
const activityKey = (c) => {
  const s = object(c.schedule);
  const days = Array.isArray(s.days) ? [...s.days].sort().join(',') : '';
  return [words(c.title), c.kind || '', s.mode || '', days, s.start || '', s.end || ''].join('|');
};
const eventKey = (b) => [words(b.title), b.source || '', minute(b.start), minute(b.end)].join('|');

/**
 * Pairs what is here with what the account has, each used once. Returns a map
 * from this browser's IDs to the account's, for the ones that are the same.
 */
function pair(theirs, mine, key, may = () => true) {
  const ids = new Map();
  const taken = new Set();
  const byId = new Set(theirs.map((x) => x.id));
  for (const x of mine) if (byId.has(x.id)) { ids.set(x.id, x.id); taken.add(x.id); }
  const free = new Map();
  for (const x of theirs) if (!taken.has(x.id) && may(x)) { const k = key(x); if (!free.has(k)) free.set(k, []); free.get(k).push(x.id); }
  for (const x of mine) {
    if (ids.has(x.id) || !may(x)) continue;
    const match = free.get(key(x))?.shift();
    if (match !== undefined) ids.set(x.id, match);
  }
  return ids;
}

/** One assignment from two copies: finished if either is, with the estimate the student set. */
function joinTask(theirs, mine) {
  const out = fill(theirs, mine);
  if (mine.status === 'done' && theirs.status !== 'done') { out.status = 'done'; out.completedAt = mine.completedAt || theirs.completedAt || null; }
  if (mine.pinned) out.pinned = true;
  out.id = theirs.id;
  return out;
}

const HOURS = 3600000;
/** The same check-in, made on both: one activity on one day, with the same length or about the same time. */
const sameCheckin = (a, b) => a.commitmentId === b.commitmentId && a.date === b.date
  && (a.minutes === b.minutes || Math.abs(+new Date(a.at) - +new Date(b.at)) < 3 * HOURS);

/** Two lists without repeats, the account's first. `key` says what a repeat is. */
function union(theirs, mine, key) {
  const seen = new Set(theirs.map(key));
  const out = [...theirs];
  for (const x of mine) { const k = key(x); if (!seen.has(k)) { seen.add(k); out.push(x); } }
  return out;
}
const days = (...lists) => [...new Set(lists.flatMap((v) => (Array.isArray(v) ? v : [])))].sort();
// The later of two dates or the larger of two texts, whichever exist.
const later = (a, b) => [a, b].filter((x) => !empty(x)).sort().at(-1) ?? null;
const earlier = (a, b) => [a, b].filter((x) => !empty(x)).sort()[0] ?? null;

const NOTES = 40;      // as many as memory.js keeps
const SEEN = { starts: 60, focus: 60, pushes: 200 };

/** What Cadence remembers, from both: every note once, the account's choices first. */
function joinMemory(theirs, mine) {
  const a = object(theirs), b = object(mine);
  const notes = union(list(a.notes), list(b.notes), (n) => words(n.text).replace(/[.!]+$/, ''))
    .sort((x, y) => String(x.at || '').localeCompare(String(y.at || ''))).slice(-NOTES);
  const seen = {};
  for (const [k, most] of Object.entries(SEEN)) {
    seen[k] = union(list(object(a.seen)[k]), list(object(b.seen)[k]), (x) => JSON.stringify(x))
      .sort((x, y) => String(x.date || '').localeCompare(String(y.date || ''))).slice(-most);
  }
  return { ...b, ...a, notes, prefs: { ...object(b.prefs), ...object(a.prefs) }, seen, ignore: { ...object(b.ignore), ...object(a.ignore) } };
}

/**
 * The account's plan with everything only this browser has added to it.
 * Neither plan given is changed. Both are in the shape saved to an account
 * (cloud.js portable()).
 * @returns {{plan: object, ids: Map<string,string>, added: {assignments: number, activities: number, events: number, checkins: number}}}
 *   `ids` says what each assignment and activity here is called in the result.
 */
export function mergePlans(account, device) {
  const a = structuredClone(object(account));
  const b = structuredClone(object(device));
  const plan = { ...b, ...a };
  const added = { assignments: 0, activities: 0, events: 0, checkins: 0 };

  // Assignments. Only ones typed in by hand can be the same under two IDs.
  const tasks = object(a.tasks);
  const mineTasks = Object.values(object(b.tasks)).filter((t) => t && t.id);
  const byHand = (t) => !/^canvas/.test(String(t.source || ''));
  const ids = pair(Object.values(tasks).filter((t) => t && t.id), mineTasks, taskKey, byHand);
  plan.tasks = { ...tasks };
  for (const t of mineTasks) {
    const same = ids.get(t.id);
    if (same) plan.tasks[same] = joinTask(plan.tasks[same], t);
    else { plan.tasks[t.id] = t; ids.set(t.id, t.id); if (t.status !== 'done') added.assignments++; }
  }

  // Activities, and their check-ins, which point at them.
  const theirs = list(a.commitments);
  const activities = pair(theirs, list(b.commitments), activityKey, (c) => !c.archived);
  plan.commitments = [...theirs];
  for (const c of list(b.commitments)) {
    const same = activities.get(c.id);
    if (same) { const i = plan.commitments.findIndex((x) => x.id === same); plan.commitments[i] = { ...fill(plan.commitments[i], c), id: same }; }
    else { plan.commitments.push(c); activities.set(c.id, c.id); if (!c.archived) added.activities++; }
  }
  for (const [from, to] of activities) ids.set(from, to);

  plan.checkins = [...list(a.checkins)];
  const known = new Set(plan.checkins.map((k) => k.id));
  for (const k of list(b.checkins)) {
    const moved = { ...k, commitmentId: activities.get(k.commitmentId) || k.commitmentId };
    if (known.has(k.id) || plan.checkins.some((x) => sameCheckin(x, moved))) continue;
    plan.checkins.push(moved);
    added.checkins++;
  }

  // Events, imported calendars' repeating rules, and the time logged on assignments.
  const before = list(a.busy).length;
  const haveEvent = new Set(list(a.busy).map((x) => x.id));
  plan.busy = union(list(a.busy), list(b.busy).filter((x) => !haveEvent.has(x.id)), eventKey);
  added.events = plan.busy.length - before;
  plan.icsSeries = union(list(a.icsSeries), list(b.icsSeries), (s) => `${s.uid || s.title}|${(s.start || []).join(',')}`);
  plan.logs = union(list(a.logs), list(b.logs).map((l) => ({ ...l, taskId: ids.get(l.taskId) || l.taskId })), (l) => [l.taskId, l.at, l.actualMin].join('|'));
  plan.courses = union(list(a.courses), list(b.courses), (c) => String(c.id));

  // Put away or changed for one day: kept from both, the account's answer first.
  const renamed = Object.fromEntries(Object.entries(object(b.dismissed)).map(([id, v]) => [ids.get(id) || id, v]));
  plan.dismissed = { ...renamed, ...object(a.dismissed) };
  plan.prompts = { ...object(b.prompts), ...object(a.prompts) };
  plan.dayOverrides = { ...object(b.dayOverrides), ...object(a.dayOverrides) };
  if (a.school || b.school) {
    plan.school = { ...object(b.school), ...object(a.school) };
    for (const k of ['off', 'early']) plan.school[k] = { ...object(object(b.school)[k]), ...object(object(a.school)[k]) };
  }

  // Showing up counts wherever it happened.
  plan.activeDays = days(a.activeDays, b.activeDays);
  const sa = object(a.streak), sb = object(b.streak);
  plan.streak = {
    ...sb, ...sa,
    freezes: Math.max(Number(sa.freezes) || 0, Number(sb.freezes) || 0),
    frozenDays: days(sa.frozenDays, sb.frozenDays),
    best: Math.max(Number(sa.best) || 0, Number(sb.best) || 0),
    lastAward: later(sa.lastAward, sb.lastAward)
  };
  plan.lastReviewWeek = later(a.lastReviewWeek, b.lastReviewWeek);

  // How long things take this student: what the account has learned, or else what this browser has.
  if (!Object.keys(object(object(a.model).biases)).length && Object.keys(object(object(b.model).biases)).length) plan.model = b.model;
  plan.memory = joinMemory(a.memory, b.memory);

  const pa = object(a.profile), pb = object(b.profile);
  plan.profile = { ...fill(pa, pb), onboarded: !!(pa.onboarded || pb.onboarded) };
  const agreed = earlier(pa.consentedAt, pb.consentedAt), told = later(pa.policySeen, pb.policySeen);
  if (agreed) plan.profile.consentedAt = agreed;
  if (told) plan.profile.policySeen = told;
  return { plan, ids, added };
}

/** "3 assignments and 1 activity", for saying what was brought along. '' when nothing was. */
export function addedWords({ assignments = 0, activities = 0, events = 0, checkins = 0 } = {}) {
  const many = (n, one, more = `${one}s`) => (n ? `${n} ${n === 1 ? one : more}` : '');
  const parts = [many(assignments, 'assignment'), many(activities, 'activity', 'activities'), many(events, 'event'), many(checkins, 'check-in')].filter(Boolean);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0] || '';
}
