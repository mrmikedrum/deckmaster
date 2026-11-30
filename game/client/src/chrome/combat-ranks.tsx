// Position-based Ranks. Arrows and their glyphs live in the columns; nameplates only select which columns are shown.
import type { JSX } from "preact";
import { Icon } from "./plates";
import type { CombatFront, CombatPairing, CombatPrototypeView } from "./view";
import "./combat-ranks.css";

export interface RankTab {
  readonly seat: string;
  readonly fronts: readonly CombatFront[];
  readonly total: number;
}

export function rankTabs(view: CombatPrototypeView): RankTab[] {
  const groups = new Map<string, CombatFront[]>();
  for (const front of view.fronts) {
    const seat = front.incoming ? view.sourceSeat : front.targetSeat;
    if (seat !== null) groups.set(seat, [...(groups.get(seat) ?? []), front]);
  }
  return Array.from(groups, ([seat, fronts]) => ({
    seat,
    fronts,
    total: fronts.reduce((n, f) => n + (view.resolved ? f.dealt : f.unblocked), 0),
  })).sort((a, b) => a.fronts[0]!.seatOrder - b.fronts[0]!.seatOrder);
}

export function splitRanks(tabs: readonly RankTab[]): boolean {
  return (
    tabs.length === 2 &&
    tabs.reduce(
      (total, tab) =>
        total + tab.fronts.flatMap((f) => f.pairings).reduce((n, p) => n + Math.max(1, p.blockers.length), 0),
      0,
    ) <= 8
  );
}

export interface RankPlate {
  readonly total: number;
  readonly active: boolean;
  readonly resolved: boolean;
}

/** One engraved arrow, drawn with a red body, a bronze outline and a narrow ink channel. */
export function RankArrow(): JSX.Element {
  return (
    <svg class="rank-arrow" aria-hidden="true" viewBox="0 0 48 142" preserveAspectRatio="none">
      <path
        class="rank-arrow-body"
        d="M24 137 C19 121 13 107 3 93 L12 96 L9 80 L19 91 C21 72 15 54 19 35 L10 16 Q15 15 21 23 L20 8 L28 8 L27 23 Q33 15 38 16 L29 35 C33 54 27 72 29 91 L39 80 L36 96 L45 93 C35 107 29 121 24 137Z"
      />
      <path
        class="rank-arrow-groove"
        d="M24 14 C18 37 30 57 24 84 C21 96 20 104 24 128 C28 104 27 96 24 84 M8 98 Q23 105 24 129 Q25 105 40 98"
        fill="none"
      />
      <path class="rank-arrow-spark" d="M24 21 L22 31 L24 44 L26 31 Z M24 112 L20 105 L24 121 L28 105 Z" />
    </svg>
  );
}

export function RankMark({
  pair,
  resolved,
  count,
}: {
  pair: CombatPairing;
  resolved: boolean;
  count: number;
}): JSX.Element {
  const power = resolved ? pair.dealt : Math.max(0, Number(pair.attacker.stats?.split("/")[0] ?? 0));
  return (
    <span
      class="rank-arrow-mark"
      aria-label={pair.blocked ? "Blocked" : `${power} ${resolved ? "dealt" : "unblocked power"}`}
    >
      <Icon kind={pair.blocked ? "shield" : "power"} />
      {pair.blocked ? pair.blockers.length > 1 ? <b>{pair.blockers.length}</b> : null : <b>{power}</b>}
      {count > 1 ? <small aria-label={`${count} identical attackers`}>×{count}</small> : null}
      {resolved && !pair.blocked ? <small aria-hidden="true">✦</small> : null}
    </span>
  );
}
