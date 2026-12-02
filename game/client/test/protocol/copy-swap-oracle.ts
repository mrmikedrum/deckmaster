// Slow comparison used in tests to verify a class really permits swapping two ids.
import type { CardId, Decision, View } from "../../src/protocol";
import { AheadSchema, ViewSchema, decisionShape } from "../../src/protocol/schema";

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

const unwrap = (s: Shape | undefined): Shape | undefined => s?.wrapped ? unwrap(s.wrapped) : s;
type Swap = (value: number) => number;

function canonical(value: unknown, input: Shape | undefined, swap: Swap): unknown {
  const s = unwrap(input);
  if (s?.type === "union") {
    const matched = (s.options as readonly Shape[]).find((arm) => typeof value === arm.type);
    return canonical(value, matched, swap);
  }
  if (typeof value === "number" && s?.pipe?.some((part) => part.name === "CardId")) return swap(value);
  if (Array.isArray(value)) {
    const rows = value.map((row) => JSON.stringify(canonical(row, s?.item, swap)));
    return s?.pipe?.some((part) => part.metadata?.unordered) ? rows.sort() : rows;
  }
  if (value && typeof value === "object") {
    const keyed = s?.key?.pipe?.some((part) => part.name === "CardIdKey");
    return Object.entries(value).map(([key, entry]) => JSON.stringify([
      keyed ? String(swap(Number(key))) : key, canonical(entry, s?.entries?.[key] ?? s?.value, swap),
    ])).sort();
  }
  return value;
}

function options(refs: readonly unknown[] | null | undefined, item: Shape | undefined, picked: readonly number[], swap: Swap, labels?: readonly string[], details?: readonly string[] | null): readonly [readonly string[], readonly (string | undefined)[]] {
  const rank = new Map<string, number>();
  const rows = (refs ?? []).map((ref, i) => {
    const signature = JSON.stringify(canonical(ref, item, (x) => x));
    const ordinal = rank.get(signature) ?? 0;
    rank.set(signature, ordinal + 1);
    return JSON.stringify([canonical(ref, item, swap), ordinal, labels?.[i], details?.[i]]);
  });
  return [[...rows].sort(), picked.map((option) => rows[option - 1])];
}

export function admitsSwap(view: View, decision: Decision | null, picked: readonly number[], a: CardId, b: CardId): boolean {
  const state = (swap: Swap) => {
    const refs = decision && "refs" in decision ? decision.refs : null;
    const shape = decision && decisionShape(decision.kind);
    const item = unwrap(shape ? shape.entries.refs : undefined)?.item;
    const preview = decision?.kind === "play" ? decision.ahead : null;
    return JSON.stringify([
      canonical(view, ViewSchema, swap),
      options(refs, item, preview ? [] : picked, swap, decision?.options, decision?.details),
      options(preview?.refs, AheadSchema.entries.refs.item, picked, swap),
    ]);
  };
  return state((x) => x) === state((x) => x === a ? b : x === b ? a : x);
}
