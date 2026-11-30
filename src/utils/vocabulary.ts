// Project vocabulary — the free-text themes, motifs and tags attached to
// scenes (and, for themes/tags, to fragments, omitted material and the other
// collections). Nothing constrains these values: every hand-typed entry and
// every AI metadata run can coin a new spelling of an existing idea, so a
// project drifts toward "Grief", "grief", "grief and loss", "Loss & grief"…
//
// This module finds those near-duplicates and rewrites values across the whole
// project. Everything here is pure: callers hand in a snapshot of the
// collections and get back only the collections that actually changed.

import type {
  BinderItem,
  CodexEntry,
  Fragment,
  MoodboardItem,
  NotebookEntry,
  OmittedMaterial,
  ResearchEntry,
} from '../types';
import { toList } from './metaValues';

export type VocabField = 'themes' | 'motifs' | 'tags';

export const VOCAB_FIELDS: VocabField[] = ['themes', 'motifs', 'tags'];

export const VOCAB_LABELS: Record<VocabField, string> = {
  themes: 'Themes',
  motifs: 'Motifs',
  tags: 'Tags',
};

export const VOCAB_SINGULAR: Record<VocabField, string> = {
  themes: 'theme',
  motifs: 'motif',
  tags: 'tag',
};

export interface VocabState {
  binder: BinderItem[];
  fragments: Fragment[];
  omittedMaterial: OmittedMaterial[];
  notebookEntries: NotebookEntry[];
  codexEntries: CodexEntry[];
  moodboardItems: MoodboardItem[];
  researchEntries: ResearchEntry[];
}

type FlatCollection = Exclude<keyof VocabState, 'binder'>;

// Which property on each non-scene collection holds each vocabulary field.
// Collections without a themes/motifs property simply don't take part in
// those fields.
const COLLECTION_FIELDS: Record<FlatCollection, Partial<Record<VocabField, string>>> = {
  fragments: { themes: 'relatedThemes', tags: 'tags' },
  omittedMaterial: { themes: 'relatedThemes', tags: 'tags' },
  notebookEntries: { tags: 'tags' },
  codexEntries: { tags: 'tags' },
  moodboardItems: { tags: 'tags' },
  researchEntries: { tags: 'tags' },
};

const FLAT_COLLECTIONS = Object.keys(COLLECTION_FIELDS) as FlatCollection[];

// ─── Normalisation ────────────────────────────────────────────────────────────

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'and', 'or', 'in', 'on', 'to', 'for', 'as', 'with', 'vs', 'versus',
]);

/**
 * Words that pad a label without changing what it's about: "sense of loss" is
 * loss, "water imagery" is water, "mother-daughter relationship" is
 * mother/daughter. Only used for the looser matches the author reviews —
 * never for the silent "same word" key.
 */
const FILLER_WORDS = new Set([
  'theme', 'motif', 'symbol', 'symbolism', 'imagery', 'metaphor', 'sense', 'feeling', 'nature',
  'idea', 'concept', 'notion', 'question', 'issue', 'aspect', 'element', 'dynamic', 'relationship',
  'relation', 'at', 'by', 'from', 'into', 'about', 'its', 'their', 'his', 'her', 'my', 'our',
  'your', 'own', 'being',
]);

function singular(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y';
  if (/(ss|us|is)$/.test(word)) return word;
  if (word.length > 3 && word.endsWith('s')) return word.slice(0, -1);
  return word;
}

function tokens(value: string): string[] {
  const words = value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const content = words.filter((w) => !STOP_WORDS.has(w));
  return (content.length > 0 ? content : words).map(singular);
}

// Suffixes stripped to find a word's root, most specific first. Deliberately
// conservative — no "-er" (mother → moth), no "-less" (powerless is not
// powerful), no "-dom" (kingdom is not king) — because a root match is
// pre-ticked on the merge card. Each entry is [suffix, replacement].
const SUFFIXES: Array<[string, string]> = [
  ['iness', 'y'], ['ness', ''], ['ment', ''], ['ship', ''], ['hood', ''], ['ful', ''],
  ['ization', ''], ['isation', ''], ['ation', ''], ['ition', ''], ['ion', ''],
  ['ical', ''], ['ial', ''], ['ality', 'al'], ['ity', ''], ['ism', ''], ['ist', ''],
  ['ance', ''], ['ence', ''], ['ant', ''], ['ent', ''],
  ['ive', ''], ['ousy', ''], ['ous', ''], ['ated', ''], ['ating', ''], ['ate', ''],
  ['ing', ''], ['ed', ''], ['al', ''], ['ic', ''], ['ly', ''], ['e', ''],
];
const MIN_STEM = 4;

function stripOnce(word: string): string {
  for (const [suf, rep] of SUFFIXES) {
    if (!word.endsWith(suf)) continue;
    const base = word.slice(0, -suf.length);
    if (base.length < MIN_STEM) continue;
    let out = base + rep;
    // trapped → trapp → trap (but keep obsess, fall, buzz)
    if ((suf === 'ed' || suf === 'ing') && /([^aeiouylsz])\1$/.test(out)) out = out.slice(0, -1);
    return out;
  }
  return word;
}

/**
 * Root of a single word, so "betrayal"/"betrayed"/"betraying", "isolation"/
 * "isolated", "loneliness"/"lonely" and "grief"/"grieving" line up.
 */
function stem(word: string): string {
  if (word.length <= MIN_STEM || /\d/.test(word)) return word;
  let w = stripOnce(stripOnce(word));
  if (w.length >= 5 && w.endsWith('v')) w = w.slice(0, -1) + 'f'; // griev → grief, surviv → survif
  return w;
}

/**
 * Key under which two values are "the same word, spelled differently":
 * case, punctuation, diacritics, possessives, plurals and filler words
 * (the/of/and…) are ignored, but word order is kept.
 */
export function exactKey(value: string): string {
  return tokens(value).join(' ');
}

/** Optimal-string-alignment distance (Levenshtein + adjacent swaps), capped at max + 1. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

function isAdjacentSwap(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const diff: number[] = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff.push(i);
  return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
}

/**
 * Is one word a probable typo of the other? Words differing in a number never
 * are ("chapter 1"/"chapter 2"), nor are words with different first letters
 * ("loyalty"/"royalty"). Short words only count a swapped pair of letters
 * ("greif"), not a different letter ("trust"/"truth", "anna"/"anne").
 */
function wordTypo(a: string, b: string): boolean {
  if (a === b || /\d/.test(a) || /\d/.test(b) || a[0] !== b[0]) return false;
  const len = Math.min(a.length, b.length);
  if (len < 5) return false;
  if (len < 7) return isAdjacentSwap(a, b);
  return editDistance(a, b, len >= 10 ? 2 : 1) <= (len >= 10 ? 2 : 1);
}

/** Same number of words, every differing word a probable typo of its counterpart. */
function phraseTypo(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  let differs = false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (!wordTypo(a[i], b[i])) return false;
    differs = true;
  }
  return differs;
}

// ─── Reading the vocabulary ───────────────────────────────────────────────────

export interface VocabEntry {
  value: string;
  /** Number of objects (scenes, fragments, notes…) carrying this exact value. */
  total: number;
  scenes: number;
  /** Titles of a few carriers, for tooltips. */
  examples: string[];
}

function walkScenes(items: BinderItem[], visit: (item: BinderItem) => void, skipTrash: boolean) {
  for (const item of items) {
    if (skipTrash && item.id === 'trash') continue;
    if (item.type === 'document') visit(item);
    if (item.children?.length) walkScenes(item.children, visit, skipTrash);
  }
}

function sceneValues(item: BinderItem, field: VocabField): string[] {
  return toList(item.sceneMetadata?.[field]);
}

function flatValues(obj: unknown, prop: string | undefined): string[] {
  if (!prop) return [];
  const v = (obj as Record<string, unknown>)[prop];
  return Array.isArray(v) ? toList(v) : [];
}

function titleOf(obj: unknown): string {
  const o = obj as { title?: string; name?: string };
  return o.title || o.name || 'Untitled';
}

/** Every distinct value of a field across the project (trash excluded), most-used first. */
export function collectVocabulary(state: VocabState, field: VocabField): VocabEntry[] {
  const map = new Map<string, VocabEntry>();
  const add = (raw: string, isScene: boolean, title: string) => {
    const value = raw.trim();
    if (!value) return;
    let e = map.get(value);
    if (!e) { e = { value, total: 0, scenes: 0, examples: [] }; map.set(value, e); }
    e.total++;
    if (isScene) e.scenes++;
    if (e.examples.length < 4) e.examples.push(title);
  };
  walkScenes(state.binder, (item) => {
    for (const v of new Set(sceneValues(item, field))) add(v, true, item.title);
  }, true);
  for (const coll of FLAT_COLLECTIONS) {
    const prop = COLLECTION_FIELDS[coll][field];
    if (!prop) continue;
    for (const obj of state[coll] as unknown[]) {
      for (const v of new Set(flatValues(obj, prop))) add(v, false, titleOf(obj));
    }
  }
  return [...map.values()].sort((a, b) => b.total - a.total || a.value.localeCompare(b.value));
}

/** Distinct values of any string-list scene metadata key, for autocomplete. */
export function collectSceneList(binder: BinderItem[], key: 'charactersPresent' | VocabField): string[] {
  const counts = new Map<string, number>();
  walkScenes(binder, (item) => {
    for (const t of toList(item.sceneMetadata?.[key])) {
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
  }, true);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v);
}

/**
 * If `value` is just a different spelling of something already in `existing`
 * (case, plural, punctuation, "the"…), return the existing spelling so new
 * entries reuse it instead of coining a near-duplicate.
 */
export function snapToExisting(value: string, existing: string[]): string {
  const trimmed = value.trim();
  if (!trimmed || existing.includes(trimmed)) return trimmed;
  const key = exactKey(trimmed);
  if (!key) return trimmed;
  return existing.find((e) => exactKey(e) === key) ?? trimmed;
}

/** snapToExisting for a whole list, dropping anything that collapses into a duplicate. */
export function snapListToExisting(values: string[], existing: string[]): string[] {
  const out: string[] = [];
  for (const v of values) {
    const s = snapToExisting(v, [...existing, ...out]);
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

// ─── Finding near-duplicates ──────────────────────────────────────────────────

export type GroupKind =
  /** Same words; only case/plural/punctuation/filler differ. Safe to merge. */
  | 'spelling'
  /**
   * Same words reordered, the same root word ("isolated" / "isolation"), the
   * same idea with padding ("sense of loss" / "loss"), or a probable typo.
   * Ticked by default but reviewed one card at a time.
   */
  | 'similar'
  /**
   * Possible matches: one value's key words all appear inside the others
   * ("grief" ⊂ "grief and guilt"), or they share most of their key words.
   * Only the hub is ticked.
   */
  | 'contains'
  /** Suggested by the AI as the same concept. */
  | 'ai';

export interface VocabGroup {
  id: string;
  kind: GroupKind;
  /** Values in the group, most-used first. */
  members: string[];
  /** Suggested surviving name. */
  canonical: string;
  /** Members ticked by default. */
  preselected: string[];
  reason?: string;
  /** AI groups only: a possible match rather than a confident synonym. */
  tentative?: boolean;
}

/** The surviving name for a merge: the most-used spelling, ties broken by shorter. */
export function pickCanonical(members: string[], counts: Map<string, number>): string {
  return [...members].sort((a, b) =>
    (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || a.length - b.length || a.localeCompare(b),
  )[0];
}

type LinkKind = 'spelling' | 'reorder' | 'root' | 'filler' | 'typo';

const LINK_REASONS: Record<Exclude<LinkKind, 'spelling'>, string> = {
  reorder: 'the same words in a different order',
  root: 'different forms of the same root word',
  filler: 'the same idea with padding like “sense of” or “imagery”',
  typo: 'a likely typo',
};

interface Analysis {
  values: string[];
  counts: Map<string, number>;
  /** Index lists of strongly-linked values (same word / close match), most-used first. */
  components: number[][];
  componentOf: number[];
  /** How each component's members were linked. */
  linkKinds: Map<number, Set<LinkKind>>;
  /** Root-word sets with padding words removed, per value. */
  core: Set<string>[];
}

const sortedKey = (words: Iterable<string>) => [...new Set(words)].sort().join(' ');

/**
 * Link values that are, with high confidence, the same label:
 *  - same word: identical after case/plural/punctuation/filler (also "free
 *    will" = "freewill");
 *  - close match: same words reordered, same root words ("isolation" /
 *    "isolated"), the same once padding like "sense of" is dropped, or a typo.
 */
function analyse(entries: VocabEntry[]): Analysis {
  const values = entries.map((e) => e.value);
  const counts = new Map(entries.map((e) => [e.value, e.total]));
  const n = values.length;
  const toks = values.map(tokens);
  const stems = toks.map((t) => t.map(stem));
  const core = toks.map((t, i) => {
    const kept = t.map((w, k) => (FILLER_WORDS.has(w) ? null : stems[i][k])).filter((w): w is string => !!w);
    return new Set(kept.length > 0 ? kept : stems[i]);
  });

  const parent = values.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const edges: Array<[number, number, LinkKind]> = [];
  const link = (a: number, b: number, kind: LinkKind) => {
    edges.push([a, b, kind]);
    parent[find(a)] = find(b);
  };

  const bucket = (key: (i: number) => string, kind: LinkKind) => {
    const map = new Map<string, number>();
    for (let i = 0; i < n; i++) {
      const k = key(i);
      if (!k) continue;
      const first = map.get(k);
      if (first === undefined) map.set(k, i);
      else if (find(first) !== find(i)) link(first, i, kind);
    }
  };
  bucket((i) => toks[i].join(' '), 'spelling');
  bucket((i) => toks[i].join(''), 'spelling');
  bucket((i) => sortedKey(toks[i]), 'reorder');
  bucket((i) => sortedKey(stems[i]), 'root');
  bucket((i) => sortedKey(core[i]), 'filler');

  // Typos — pairwise, pruned to same word count and first letter.
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (toks[i].length !== toks[j].length || values[i][0]?.toLowerCase() !== values[j][0]?.toLowerCase()) continue;
      if (find(i) === find(j)) continue;
      if (phraseTypo(toks[i], toks[j])) link(i, j, 'typo');
    }
  }

  const byRoot = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    (byRoot.get(r) ?? byRoot.set(r, []).get(r)!).push(i);
  }
  const components = [...byRoot.values()];
  const componentOf: number[] = new Array(n);
  components.forEach((idx, c) => idx.forEach((i) => { componentOf[i] = c; }));
  const linkKinds = new Map<number, Set<LinkKind>>();
  for (const [a, , kind] of edges) {
    const c = componentOf[a];
    (linkKinds.get(c) ?? linkKinds.set(c, new Set()).get(c)!).add(kind);
  }
  return { values, counts, components, componentOf, linkKinds, core };
}

export interface VocabCluster {
  /** The name the cluster would merge into. */
  canonical: string;
  /** Every spelling in the cluster, most-used first. */
  members: string[];
  total: number;
}

/**
 * The vocabulary with obvious variants folded together — one entry per idea
 * the string matcher can already see. Sent to the AI so it reasons about
 * ideas rather than spellings, and its answers can be expanded back to every
 * spelling.
 */
export function vocabClusters(entries: VocabEntry[]): VocabCluster[] {
  const { values, counts, components } = analyse(entries);
  return components.map((idx) => {
    const members = idx.map((i) => values[i]);
    return {
      canonical: pickCanonical(members, counts),
      members: sortByUse(members, counts),
      total: members.reduce((s, m) => s + (counts.get(m) ?? 0), 0),
    };
  });
}

export function findDuplicateGroups(entries: VocabEntry[]): VocabGroup[] {
  const { values, counts, components, componentOf, linkKinds, core } = analyse(entries);
  const n = values.length;
  const groups: VocabGroup[] = [];

  components.forEach((idx, c) => {
    if (idx.length < 2) return;
    const members = idx.map((i) => values[i]);
    const kinds = linkKinds.get(c) ?? new Set<LinkKind>();
    const isSpelling = [...kinds].every((k) => k === 'spelling');
    const why = [...kinds].filter((k): k is Exclude<LinkKind, 'spelling'> => k !== 'spelling').map((k) => LINK_REASONS[k]);
    groups.push({
      id: `${isSpelling ? 'spelling' : 'similar'}:${exactKey(values[idx[0]])}`,
      kind: isSpelling ? 'spelling' : 'similar',
      members: sortByUse(members, counts),
      canonical: pickCanonical(members, counts),
      preselected: members,
      reason: isSpelling
        ? 'Same words — only capitalisation, plurals, spacing, punctuation or filler words differ.'
        : `Looks like ${why.join('; or ')}.`,
    });
  });

  // Possible matches: values sharing their key words with a short "hub"
  // value. Built as a star around each hub — never chained — so one common
  // word doesn't sweep half the vocabulary into a single group. Only each
  // component's canonical spelling acts as a hub, so "Grief"/"grief" yield one
  // group, not two.
  //   - contains: every key word of the hub appears in the other value
  //     ("grief" ⊂ "grief and guilt", "abandonment" ⊂ "fear of being abandoned");
  //   - overlap: they share at least two key words and most of their words
  //     ("mother-daughter bond" / "mothers and daughters at war").
  const rank = new Map(values.map((v, i) => [v, i]));
  const hubs = components.map((idx) => rank.get(pickCanonical(idx.map((i) => values[i]), counts))!);
  const loose: Array<{ hub: number; others: number[]; overlapOnly: boolean }> = [];
  for (const h of hubs) {
    const hc = core[h];
    if (hc.size === 0 || hc.size > 3) continue;
    const others: number[] = [];
    let anyContains = false;
    for (let j = 0; j < n; j++) {
      if (componentOf[j] === componentOf[h]) continue;
      const jc = core[j];
      let shared = 0;
      for (const w of hc) if (jc.has(w)) shared++;
      if (shared === 0) continue;
      if (shared === hc.size && jc.size > hc.size && jc.size <= hc.size + 4) {
        others.push(j);
        anyContains = true;
        continue;
      }
      const jaccard = shared / (hc.size + jc.size - shared);
      if (shared < 2 || jaccard < 0.5) continue;
      // Report each overlapping pair once, from the smaller / more-used side.
      const jHub = hubs[componentOf[j]];
      if (hc.size > jc.size || (hc.size === jc.size && h > jHub)) continue;
      others.push(j);
    }
    if (others.length > 0) loose.push({ hub: h, others, overlapOnly: !anyContains });
  }

  // Drop a star that adds nothing over a bigger one.
  const sets = loose.map((g) => new Set([g.hub, ...g.others]));
  const seen = new Set<string>();
  loose.forEach((g, k) => {
    const sig = [...sets[k]].sort((a, b) => a - b).join(',');
    if (seen.has(sig)) return;
    seen.add(sig);
    const subsumed = sets.some((other, m) => m !== k && other.size > sets[k].size && [...sets[k]].every((x) => other.has(x)));
    if (subsumed) return;
    const hub = values[g.hub];
    groups.push({
      id: `contains:${exactKey(hub)}`,
      kind: 'contains',
      members: [hub, ...sortByUse(g.others.map((j) => values[j]), counts)],
      canonical: hub,
      // Nothing beyond the hub is ticked: "power" vs "political power" is a
      // judgement call only the author can make.
      preselected: [hub],
      reason: g.overlapOnly
        ? `These share most of their key words with “${hub}”. Tick the ones that really mean the same thing.`
        : `The key words of “${hub}” appear in the others. Tick the ones that really mean the same thing.`,
    });
  });

  const order: Record<GroupKind, number> = { spelling: 0, similar: 1, ai: 2, contains: 3 };
  return groups.sort((a, b) =>
    order[a.kind] - order[b.kind] ||
    groupWeight(b, counts) - groupWeight(a, counts) ||
    a.canonical.localeCompare(b.canonical),
  );
}

function sortByUse(members: string[], counts: Map<string, number>): string[] {
  return [...members].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || a.localeCompare(b));
}

function groupWeight(g: VocabGroup, counts: Map<string, number>): number {
  return g.members.reduce((s, m) => s + (counts.get(m) ?? 0), 0);
}

// ─── Cross-field overlap ──────────────────────────────────────────────────────

export interface FieldOverlap {
  key: string;
  /** The spellings used in each field where the idea appears, with use counts. */
  byField: Partial<Record<VocabField, { values: string[]; total: number }>>;
}

/** Ideas filed under more than one of themes / motifs / tags. */
export function findFieldOverlaps(byField: Record<VocabField, VocabEntry[]>): FieldOverlap[] {
  const map = new Map<string, FieldOverlap>();
  for (const field of VOCAB_FIELDS) {
    for (const e of byField[field]) {
      const key = exactKey(e.value);
      if (!key) continue;
      let o = map.get(key);
      if (!o) { o = { key, byField: {} }; map.set(key, o); }
      const slot = o.byField[field] ?? (o.byField[field] = { values: [], total: 0 });
      slot.values.push(e.value);
      slot.total += e.total;
    }
  }
  return [...map.values()]
    .filter((o) => Object.keys(o.byField).length > 1)
    .sort((a, b) => totalOf(b) - totalOf(a) || a.key.localeCompare(b.key));
}

function totalOf(o: FieldOverlap): number {
  return Object.values(o.byField).reduce((s, f) => s + (f?.total ?? 0), 0);
}

// ─── Rewriting the vocabulary ────────────────────────────────────────────────

export type VocabOp =
  /** Rename values within one field. A `null` target deletes the value. */
  | { type: 'rename'; field: VocabField; mapping: Record<string, string | null> }
  /**
   * Move values from one field to another under a single name. Objects that
   * have no `to` field (e.g. notebook entries have no themes) are left as-is.
   */
  | { type: 'move'; from: VocabField; to: VocabField; values: string[]; target: string };

export interface VocabOpResult {
  patch: Partial<VocabState>;
  /** Objects (scenes, fragments, …) whose values changed. */
  changed: number;
}

type FieldRecord = Partial<Record<VocabField, string[]>>;

function dedupe(values: string[]): string[] {
  const out: string[] = [];
  for (const v of values) if (v && !out.includes(v)) out.push(v);
  return out;
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Apply an op to one object's fields; returns only the fields that changed. */
function applyToRecord(rec: FieldRecord, op: VocabOp): FieldRecord | null {
  const out: FieldRecord = {};
  if (op.type === 'rename') {
    const cur = rec[op.field];
    if (!cur) return null;
    const next = dedupe(cur.map((v) => (v in op.mapping ? op.mapping[v] : v)).filter((v): v is string => !!v));
    if (sameList(cur, next)) return null;
    out[op.field] = next;
    return out;
  }
  const src = rec[op.from];
  const dst = rec[op.to];
  if (!src || !dst) return null;
  const moving = new Set(op.values);
  if (!src.some((v) => moving.has(v))) return null;
  out[op.from] = src.filter((v) => !moving.has(v));
  out[op.to] = dedupe([...dst, op.target]);
  return out;
}

function mapTree(items: BinderItem[], fn: (item: BinderItem) => BinderItem): [BinderItem[], boolean] {
  let any = false;
  const next = items.map((item) => {
    let updated = fn(item);
    if (item.children?.length) {
      const [kids, changed] = mapTree(item.children, fn);
      if (changed) updated = { ...updated, children: kids };
    }
    if (updated !== item) any = true;
    return updated;
  });
  return [any ? next : items, any];
}

/**
 * Apply a rename/merge/delete/move across the whole project — scenes
 * (including those in the trash, so restoring one doesn't resurrect an old
 * spelling) and every collection that carries the field.
 */
export function applyVocabOp(state: VocabState, op: VocabOp): VocabOpResult {
  let changed = 0;
  const patch: Partial<VocabState> = {};

  const [binder, binderChanged] = mapTree(state.binder, (item) => {
    if (!item.sceneMetadata) return item;
    const rec: FieldRecord = {};
    for (const f of VOCAB_FIELDS) rec[f] = sceneValues(item, f);
    const diff = applyToRecord(rec, op);
    if (!diff) return item;
    changed++;
    return { ...item, sceneMetadata: { ...item.sceneMetadata, ...diff } };
  });
  if (binderChanged) patch.binder = binder;

  for (const coll of FLAT_COLLECTIONS) {
    const props = COLLECTION_FIELDS[coll];
    let collChanged = false;
    const next = (state[coll] as unknown[]).map((obj) => {
      const rec: FieldRecord = {};
      for (const f of VOCAB_FIELDS) {
        const p = props[f];
        if (p) rec[f] = flatValues(obj, p);
      }
      const diff = applyToRecord(rec, op);
      if (!diff) return obj;
      changed++;
      collChanged = true;
      const updated: Record<string, unknown> = { ...(obj as Record<string, unknown>) };
      for (const f of Object.keys(diff) as VocabField[]) updated[props[f]!] = diff[f];
      return updated;
    });
    if (collChanged) (patch as Record<string, unknown>)[coll] = next;
  }

  return { patch, changed };
}

/** Every tag actually in use anywhere (including trash), for pruning the tag autocomplete list. */
export function tagsInUse(state: VocabState): Set<string> {
  const used = new Set<string>();
  walkScenes(state.binder, (item) => sceneValues(item, 'tags').forEach((t) => used.add(t.trim().toLowerCase())), false);
  for (const coll of FLAT_COLLECTIONS) {
    for (const obj of state[coll] as unknown[]) flatValues(obj, 'tags').forEach((t) => used.add(t.trim().toLowerCase()));
  }
  return used;
}
