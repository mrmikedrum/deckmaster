// Card ids are the wire's branded references, including when they are record keys.
// Compare the whole public model before and after a transposition. Hashing only individual
// card views would miss the rest of the table, and comparing their incoming references
// one by one would split symmetric relations, such as two attackers aimed at the same player.
import { contentHash } from "./content-hash";
import type { Card, Decision, View } from "./decode";
import type { CardId } from "./schema";
import { AheadSchema, CardSchema, ViewSchema, decisionShape } from "./schema";

interface Shape {
  readonly type: string;
  readonly entries?: Readonly<Record<string, Shape>>;
  readonly item?: Shape;
  readonly key?: Shape;
  readonly value?: Shape;
  readonly wrapped?: Shape;
  readonly options?: readonly unknown[];
  readonly pipe?: readonly { readonly type: string; readonly name?: string; readonly metadata?: { readonly ordered?: boolean } }[];
}

type Rename = (id: CardId) => number;
interface Part {
  readonly value: string;
  readonly ids: ReadonlySet<CardId>;
  rename(change: Rename, touches: (ids: ReadonlySet<CardId>) => boolean): string;
}

const none = new Set<CardId>();
const atom = (value: unknown): Part => {
  const text = JSON.stringify(value) ?? "undefined";
  return { value: text, ids: none, rename: () => text };
};
const ref = (id: CardId): Part => ({ value: String(id), ids: new Set([id]), rename: (change) => String(change(id)) });
const collection = (parts: readonly Part[], unordered: boolean, object = false): Part => {
  const join = (values: string[]): string => {
    const inside = (unordered ? values.sort() : values).join(",");
    return object ? `{${inside}}` : `[${inside}]`;
  };
  const value = join(parts.map((p) => p.value));
  const ids = new Set(parts.flatMap((p) => [...p.ids]));
  return { value, ids, rename: (change, touches) => join(parts.map((p) => touches(p.ids) ? p.rename(change, touches) : p.value)) };
};

const brand = (shape: Shape | undefined): string | undefined => shape?.pipe?.find((part) => part.type === "brand")?.name;
const unwrap = (shape: Shape | undefined): Shape | undefined => shape?.wrapped ? unwrap(shape.wrapped) : shape;

function structure(value: unknown, input?: Shape, card?: (value: Card, part: Part) => void): Part {
  const shape = unwrap(input);
  if (value == null) return atom(value);
  if (shape?.type === "union") {
    // An object alternative is identified by the keys in its decoded value. Primitive
    // alternatives use their wire type, so a player name or a stack id never renames as a card.
    const option = (shape.options as readonly Shape[]).find((s) =>
      s.entries ? typeof value === "object" && Object.keys(s.entries).some((k) => Object.hasOwn(value as object, k)) : typeof value === s.type);
    return structure(value, option, card);
  }
  if (typeof value === "number" && brand(shape) === "CardId") return ref(value as CardId);
  if (Array.isArray(value)) {
    return collection(value.map((v) => structure(v, shape?.item, card)), !shape?.pipe?.some((p) => p.metadata?.ordered));
  }
  if (typeof value !== "object") return atom(value);
  const keyed = brand(shape?.key) === "CardIdKey";
  const part = collection(Object.entries(value).map(([key, child]) => collection([
    keyed ? ref(Number(key) as CardId) : atom(key),
    structure(child, shape?.entries?.[key] ?? shape?.value, card),
  ], false)), true, true);
  if (shape === CardSchema) card?.(value as Card, part);
  return part;
}

/** Each offer carries its ref, label and detail together. Option numbers are positions, not values.
 *  Preserve the order within an identical ref's menu (e.g. blue then red for a mana source). */
function offers(refs: readonly unknown[], shape: Shape | undefined, labels: readonly string[] = [], details: readonly string[] | null = null, picked: readonly number[] = []): Part {
  const rank = new Map<string, number>();
  const counts = new Map<number, number>();
  for (const option of picked) counts.set(option, (counts.get(option) ?? 0) + 1);
  return collection(refs.map((r, i) => {
    const target = structure(r, shape);
    const ordinal = rank.get(target.value) ?? 0;
    rank.set(target.value, ordinal + 1);
    return collection([target, atom(ordinal), atom(labels[i]), atom(details?.[i]), atom(counts.get(i + 1) ?? 0)], false);
  }), true);
}

function options(d: Decision | null, picked: readonly number[]): Part {
  if (!d) return atom(null);
  const shape = decisionShape(d.kind);
  const refs = ("refs" in d ? d.refs : null) ?? d.options.map(() => null);
  const preview = d.kind === "play" ? d.ahead : null;
  const immediate = offers(refs, unwrap(shape?.entries.refs)?.item, d.options, d.details, preview ? [] : picked);
  const ahead = preview ? offers(preview.refs, AheadSchema.entries.refs.item, [], null, picked) : atom(null);
  return collection([immediate, ahead], false);
}

/** Representative of each equivalence class, in id order. Bucket by the card view with
 *  every card id erased, then compare the canonical public view and offers under the swap. */
export function cardCopyKeys(view: View, decision: Decision | null, picked: readonly number[] = []): Readonly<Record<number, string>> {
  const hashes = new Map<CardId, { name: string; hash: string }>();
  const table = structure(view, ViewSchema, (c, part) => {
    if (!hashes.has(c.id)) hashes.set(c.id, { name: c.name, hash: contentHash(part.rename(() => 0, (ids) => ids.size > 0)) });
  });
  const decisionOptions = options(decision, picked);
  const classes = new Map<string, CardId[]>();
  const keys: Record<number, string> = {};
  for (const [id, { name, hash }] of [...hashes].sort(([a], [b]) => a - b)) {
    const candidates = classes.get(hash);
    const match = candidates?.find((other) => {
      const change: Rename = (ref) => ref === id ? other : ref === other ? id : ref;
      const touches = (ids: ReadonlySet<CardId>): boolean => ids.has(id) || ids.has(other);
      return table.value === table.rename(change, touches) && decisionOptions.value === decisionOptions.rename(change, touches);
    });
    keys[id] = `${name}|${hash}:${match ?? id}`;
    if (match === undefined) {
      if (candidates) candidates.push(id);
      else classes.set(hash, [id]);
    }
  }
  return keys;
}
