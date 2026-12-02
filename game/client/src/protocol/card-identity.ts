// Follow branded wire references. An ordered position is part of a reference's path;
// an unordered collection contributes a multiset of records normalized for each card.
import { contentHash } from "./content-hash";
import type { Card, Decision, View } from "./decode";
import type { CardId } from "./schema";
import { AheadSchema, CardSchema, ViewSchema, decisionShape } from "./schema";
import type { WhatIf } from "./what-if";

interface Shape {
  readonly type: string;
  readonly entries?: Readonly<Record<string, Shape>>;
  readonly item?: Shape;
  readonly key?: Shape;
  readonly value?: Shape;
  readonly wrapped?: Shape;
  readonly options?: readonly unknown[];
  readonly pipe?: readonly { readonly type: string; readonly name?: string; readonly metadata?: { readonly unordered?: boolean } }[];
}

export type CardCopyKeys = Readonly<Record<number, string>>;

const brand = (s: Shape | undefined, name: string): boolean => s?.pipe?.some((item) => item.type === "brand" && item.name === name) ?? false;
const unordered = (s: Shape | undefined): boolean => s?.pipe?.some((item) => item.metadata?.unordered) ?? false;
const unwrap = (s: Shape | undefined): Shape | undefined => s?.wrapped ? unwrap(s.wrapped) : s;

function matching(s: Shape | undefined, value: unknown): Shape | undefined {
  const shape = unwrap(s);
  if (shape?.type !== "union") return shape;
  return (shape.options as readonly Shape[]).find((option) => option.entries
    ? value != null && typeof value === "object" && Object.keys(option.entries).some((k) => Object.hasOwn(value, k))
    : typeof value === option.type);
}

interface Atom {
  readonly path: string;
  readonly value: unknown;
  readonly shape: Shape | undefined;
  readonly key?: CardId;
}

type Project = (value: unknown, path: string, out: Atom[]) => void;

/** Compile the dependency paths once. A scalar with no card reference, such as
 *  a life total, never enters the projection or invalidates its signatures. */
function project(input: Shape | undefined): Project | undefined {
  const s = unwrap(input);
  if (!s) return undefined;
  if (s === CardSchema || brand(s, "CardId")) {
    return (value, path, out) => { if (value != null) out.push({ path, value, shape: s }); };
  }
  if (s.type === "union") {
    const arms = new Map((s.options as readonly Shape[]).map((arm) => [arm, project(arm)]));
    if (![...arms.values()].some(Boolean)) return undefined;
    return (value, path, out) => {
      const arm = matching(s, value);
      if (arm) arms.get(arm)?.(value, path, out);
    };
  }
  const each = project(s.item);
  if (s.item && each) {
    const item = s.item;
    return unordered(s)
      ? (value, path, out) => { if (Array.isArray(value)) for (const row of value) out.push({ path, value: row, shape: item }); }
      : (value, path, out) => { if (Array.isArray(value)) value.forEach((row, i) => each(row, `${path}[${i}]`, out)); };
  }
  if (s.entries) {
    const fields = Object.entries(s.entries).flatMap(([key, child]) => {
      const visit = project(child);
      return visit ? [[key, visit] as const] : [];
    });
    if (fields.length) return (value, path, out) => {
      if (value != null) for (const [key, visit] of fields) visit((value as Record<string, unknown>)[key], `${path}.${key}`, out);
    };
  }
  if (brand(s.key, "CardIdKey")) return (value, path, out) => {
    for (const [key, entry] of Object.entries(value ?? {})) out.push({ path, value: entry, shape: s.value, key: Number(key) as CardId });
  };
  const entry = project(s.value);
  if (entry) return (value, path, out) => {
    for (const [key, row] of Object.entries(value ?? {})) entry(row, `${path}[${JSON.stringify(key)}]`, out);
  };
  return undefined;
}

const projectView = project(ViewSchema)!;

type Token = string | CardId;
const literal = (value: unknown): string => JSON.stringify(value) ?? "undefined";

type Encode = (value: unknown, out: Token[]) => void;
const encodeLiteral: Encode = (value, out) => { out.push(literal(value)); };
const encoders = new WeakMap<Shape, Encode>();

/** Compile the schema's encoders once. Only the branded branches emit numeric
 *  tokens. Ordinary values are emitted directly as JSON. */
function encoder(input: Shape | undefined): Encode {
  const s = unwrap(input);
  if (!s) return encodeLiteral;
  const cached = encoders.get(s);
  if (cached) return cached;
  const encode = compile(s);
  encoders.set(s, encode);
  return encode;
}

function compile(s: Shape): Encode {
  if (brand(s, "CardId")) return (value, out) => {
    out.push(typeof value === "number" ? value as CardId : literal(value));
  };
  if (s.type === "union") {
    const arms = new Map((s.options as readonly Shape[]).map((arm) => [arm, encoder(arm)]));
    return (value, out) => (arms.get(matching(s, value)!) ?? encodeLiteral)(value, out);
  }
  if (s.item) {
    const item = encoder(s.item);
    if (!unordered(s) && item === encodeLiteral) return encodeLiteral;
    if (!unordered(s)) return (value, out) => {
      if (!Array.isArray(value)) return encodeLiteral(value, out);
      out.push("[");
      for (const row of value) { item(row, out); out.push(","); }
      out.push("]");
    };
    return (value, out) => {
      if (!Array.isArray(value)) return encodeLiteral(value, out);
      const rows = value.map((row) => {
        const part: Token[] = [];
        item(row, part);
        return { part, order: part.join("") };
      });
      out.push("[");
      for (const { part } of rows.sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0)) out.push(...part, ",");
      out.push("]");
    };
  }
  if (s.entries || s.value) {
    const fields = Object.fromEntries(Object.entries(s.entries ?? {}).map(([k, child]) => [k, { name: literal(k), encode: encoder(child) }]));
    const entry = encoder(s.value), keyed = brand(s.key, "CardIdKey");
    return (value, out) => {
      if (!value || typeof value !== "object") return encodeLiteral(value, out);
      const object = value as Record<string, unknown>;
      out.push("{");
      for (const key of Object.keys(object).sort()) {
        const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
        out.push(keyed ? Number(key) as CardId : field?.name ?? literal(key), ":");
        (field?.encode ?? entry)(object[key], out);
        out.push(",");
      }
      out.push("}");
    };
  }
  return encodeLiteral;
}

type Signatures = Map<CardId, number[]>;

/** Intern each normalized reference once. Visiting the inverted index in insertion
 *  order gives every card a canonical multiset without sorting its references. */
function collect() {
  const refs = new Map<string, Map<CardId, number>>();
  return {
    add(path: string, parts: readonly Token[]): void {
      for (const id of new Set(parts.filter((part): part is CardId => typeof part === "number"))) {
        const key = `${path}\0${parts.map((part) => part === id ? "*" : part).join("")}`;
        let counts = refs.get(key);
        if (!counts) refs.set(key, counts = new Map());
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    },
    finish(): Signatures {
      const signatures: Signatures = new Map();
      let ref = 0;
      for (const counts of refs.values()) {
        for (const [id, count] of counts) {
          let list = signatures.get(id);
          if (!list) signatures.set(id, list = []);
          list.push(ref, count);
        }
        ref++;
      }
      return signatures;
    },
  };
}

const append = (index: ReturnType<typeof collect>, refs: readonly unknown[], shape: Shape | undefined, path: string, picked: readonly number[], offered: ReadonlyMap<number, string>, labels?: readonly string[], details?: readonly string[] | null): void => {
  const rank = new Map<string, number>(), positions = new Map<number, number[]>();
  const encode = encoder(shape);
  picked.forEach((option, position) => {
    const prior = positions.get(option);
    if (prior) prior.push(position);
    else positions.set(option, [position]);
  });
  refs.forEach((ref, i) => {
    const part: Token[] = [];
    encode(ref, part);
    const key = part.join("");
    const ordinal = rank.get(key) ?? 0;
    rank.set(key, ordinal + 1);
    // Ref rows are interchangeable across copies. A source's own menu order is part of its row.
    index.add(path, [...part, "\0", literal([ordinal, labels?.[i], details?.[i], positions.get(i + 1) ?? [], offered.get(i + 1)])]);
  });
};

interface ViewIndex {
  readonly signatures: Signatures;
  readonly cards: Map<CardId, { name: string; hash: string }>;
  readonly drafts: Map<string, CardIdentity>;
}
const views = new WeakMap<View, ViewIndex>();
let last: { fingerprint: string; index: ViewIndex } | undefined;

function viewIndex(view: View): ViewIndex {
  const cached = views.get(view);
  if (cached) return cached;
  const atoms: Atom[] = [];
  projectView(view, "", atoms);
  const fingerprint = JSON.stringify(atoms.map(({ path, value, key }) => [path, value, key]));
  if (last?.fingerprint === fingerprint) {
    views.set(view, last.index);
    return last.index;
  }
  const index = collect(), cards: ViewIndex["cards"] = new Map();
  for (const atom of atoms) {
    const part: Token[] = [];
    encoder(atom.shape)(atom.value, part);
    if (atom.key !== undefined) part.unshift(atom.key, ":");
    index.add(atom.path, part);
    if (atom.shape === CardSchema) {
      const c = atom.value as Card;
      if (!cards.has(c.id)) cards.set(c.id, { name: c.name, hash: contentHash(part.map((p) => p === c.id ? "*" : p).join("")) });
    }
  }
  const made = { signatures: index.finish(), cards, drafts: new Map<string, CardIdentity>() };
  last = { fingerprint, index: made };
  views.set(view, made);
  return made;
}

interface CardIdentity {
  readonly keys: CardCopyKeys;
  /** The same classification before picks, for validating the inactive members of a cycling pile. */
  readonly undrafted: CardCopyKeys;
}

/** Card classes under the public references and the ordered option draft.
 *  Normalizing one id at a time can conservatively split reciprocal attachments:
 *  each record still names the other card even when swapping both preserves the model. */
export function cardIdentity(view: View, decision: Decision | null, picked: readonly number[], preview: Pick<WhatIf, "available" | "unverified"> | null): CardIdentity {
  return classified(viewIndex(view), decision, picked, preview);
}

function classified(view: ViewIndex, decision: Decision | null, picked: readonly number[], preview: Pick<WhatIf, "available" | "unverified"> | null): CardIdentity {
  const { signatures, cards, drafts } = view;
  const stamp = JSON.stringify([decision, picked, preview?.available, preview?.unverified]);
  const cached = drafts.get(stamp);
  if (cached) return cached;
  const index = collect();
  if (decision) {
    const ahead = decision.kind === "play" ? decision.ahead : null;
    const refs = ("refs" in decision ? decision.refs : null) ?? [];
    const shape = decisionShape(decision.kind);
    const offered = new Map<number, string>();
    for (const option of preview?.available ?? []) offered.set(option, "available");
    for (const option of preview?.unverified ?? []) offered.set(option, "unverified");
    append(index, refs, unwrap(shape?.entries.refs)?.item, "offers", ahead ? [] : picked, ahead ? new Map() : offered, decision.options, decision.details);
    if (ahead) append(index, ahead.refs, AheadSchema.entries.refs.item, "ahead", picked, offered);
  }
  const options = index.finish();
  const classes = new Map<string, { first: CardId; members: CardId[] }>();
  for (const id of cards.keys()) {
    const key = `${signatures.get(id)?.join(",")}|${options.get(id)?.join(",")}`;
    const group = classes.get(key);
    if (group) {
      if (id < group.first) group.first = id;
      group.members.push(id);
    } else classes.set(key, { first: id, members: [id] });
  }
  const keys: Record<number, string> = {};
  for (const { first, members } of classes.values()) {
    const { name, hash } = cards.get(first)!;
    for (const id of members) keys[id] = `${name}|${hash}:${first}`;
  }
  if (drafts.size >= 64) drafts.clear();
  const result: CardIdentity = {
    keys,
    get undrafted() { return picked.length ? classified(view, decision, [], preview).keys : keys; },
  };
  drafts.set(stamp, result);
  return result;
}
