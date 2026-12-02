import * as v from "valibot";
import { cardId, cardOrPlayer, decisionId } from "./schema";

export interface WhatIfRequest {
  readonly gen: number | null;
  readonly id: number;
  readonly revision: number;
  readonly answer: readonly number[];
  readonly attackCandidates?: readonly number[];
}

const outcome = v.object({
  ifUnblocked: v.boolean(),
  players: v.array(v.object({ player: v.string(), damage: v.number(), life: v.number(), poison: v.number() })),
  creatures: v.array(v.object({ card: cardId, died: v.boolean(), zone: v.string() })),
  damage: v.array(v.object({ source: cardId, target: cardOrPlayer, amount: v.number() })),
  assumptions: v.array(v.string()),
});

const preview = v.object({
  ok: v.literal(true),
  id: decisionId,
  revision: v.number(),
  committable: v.boolean(),
  paymentUnverified: v.optional(v.boolean()),
  validationUnverified: v.optional(v.boolean()),
  reason: v.optional(v.string()),
  available: v.array(v.number()),
  unverified: v.optional(v.array(v.number()), []),
  allAttack: v.optional(v.record(v.string(), v.array(v.number())), {}),
  attackSubset: v.optional(v.object({ additions: v.array(v.number()), reason: v.optional(v.string()) })),
  costs: v.array(v.string()),
  limited: v.boolean(),
  outcome: v.optional(outcome),
});
export type WhatIf = v.InferOutput<typeof preview>;
export type CombatOutcome = v.InferOutput<typeof outcome>;

export function decodeWhatIf(json: unknown, body: WhatIfRequest): WhatIf | null {
  const result = v.safeParse(preview, json);
  return result.success && result.output.id === body.id && result.output.revision === body.revision
    && !!result.output.attackSubset === !!body.attackCandidates ? result.output : null;
}
