// Throwaway combat directions, on the real table. The pointer-transparent faces are picked by the canvas gesture path.
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { FlowJoint, PlaneOrigin, PlaneTarget, PlaneBanner, planeOf } from "./combat-plane";
import { RankArrow, RankMark } from "./combat-ranks";
import { Icon } from "./plates";
import type { Send } from "./send";
import type { CombatCrest, CombatFighter, CombatFront, CombatPairing, CombatPlane, CombatPrototypeView } from "./view";
import "./combat-prototype.css";

interface Lane {
  readonly pair: CombatPairing;
  readonly front: CombatFront;
}

function Face({ card, symbols = false }: { card: CombatFighter; symbols?: boolean }): JSX.Element {
  return (
    <div
      class={`combat-face${card.fallen ? " fallen" : ""}${card.mark ? ` mark-${card.mark}` : ""}`}
      data-combat-card={card.id}
    >
      {card.image ? (
        <img src={card.image} alt={card.name} draggable={false} />
      ) : (
        <span class="combat-face-name">{card.name}</span>
      )}
      {card.stats !== null ? <b class="combat-pt">{card.stats}</b> : null}
      {card.damage || card.fallen ? (
        <span class="combat-hit">
          {card.damage ? (symbols ? `✦ ${card.damage}` : `${card.damage} damage`) : ""}
          {card.damage && card.fallen ? " · " : ""}
          {card.fallen ? symbols ? <Icon kind="graveyard" /> : "Died" : ""}
        </span>
      ) : null}
    </div>
  );
}

function Signal({
  pair,
  resolved,
  symbols = false,
}: {
  pair: CombatPairing;
  resolved: boolean;
  symbols?: boolean;
}): JSX.Element {
  if (symbols)
    return (
      <span class="combat-signal" aria-label={pair.blocked ? "Blocked" : "Unblocked"}>
        <Icon kind={pair.blocked ? "shield" : "power"} />
        {pair.blockers.length > 1
          ? pair.blockers.length
          : !pair.blocked && !resolved
            ? (pair.attacker.stats?.split("/")[0] ?? "0")
            : null}
        {resolved && pair.dealt > 0 ? (
          <span class="combat-through" aria-label={`${pair.dealt} damage to defender`}>
            ➜ {pair.dealt}
          </span>
        ) : null}
      </span>
    );
  if (resolved)
    return (
      <span class="combat-signal">
        {pair.dealt > 0 ? (
          <>
            <b>{pair.dealt}</b> {pair.blocked ? "through" : "dealt"}
          </>
        ) : null}
      </span>
    );
  if (pair.blockers.length > 0)
    return (
      <span class="combat-signal">
        <Icon kind="shield" />
        {pair.blockers.length > 1 ? `${pair.blockers.length} blockers` : null}
      </span>
    );
  if (pair.blocked) return <span class="combat-signal">Blocked</span>;
  return (
    <span class="combat-signal">
      <Icon kind="power" />
      {pair.attacker.stats?.split("/")[0] ?? "0"}
    </span>
  );
}

function Column({
  pair,
  resolved,
  symbols = false,
  count = 1,
  compact = false,
  plane,
  front,
}: {
  pair: CombatPairing;
  resolved: boolean;
  symbols?: boolean;
  count?: number;
  compact?: boolean;
  plane?: CombatPlane | undefined;
  front?: CombatFront;
}): JSX.Element {
  return (
    <div
      class={`combat-column${pair.blockers.length ? " opposed" : ""}${compact ? " compact" : ""}`}
      style={{ "--blockers": Math.max(1, pair.blockers.length) }}
      data-combat-column={pair.attacker.id}
      data-attacker-count={count}
    >
      <Face card={pair.attacker} symbols={symbols} />
      <div class="combat-joint">
        {plane && front ? (
          <FlowJoint pair={pair} front={front} plane={plane} resolved={resolved} count={count} />
        ) : (
          <Signal pair={pair} resolved={resolved} symbols={symbols} />
        )}
        {!plane && count > 1 ? (
          <span class="combat-signal combat-copy-count" aria-label={`${count} identical attackers`}>
            ×{count}
          </span>
        ) : null}
        {pair.attacker.keywords.some((k) => !plane || k !== "Trample" || !pair.blocked) ? (
          <span class="combat-keyword">
            {pair.attacker.keywords.filter((k) => !plane || k !== "Trample" || !pair.blocked).join(" · ")}
          </span>
        ) : null}
      </div>
      <div class="combat-blockers">
        {pair.blockers.map((b) => (
          <Face key={b.id} card={b} symbols={symbols} />
        ))}
      </div>
    </div>
  );
}

function Target({ front, resolved }: { front: CombatFront; resolved: boolean }): JSX.Element {
  return (
    <div class={`combat-target${front.incoming ? " incoming" : ""}`}>
      {front.targetCard ? <Face card={front.targetCard} /> : null}
      <span class="combat-target-name">{front.target}</span>
      <span class="combat-total">
        <Icon kind="power" />
        <b>{resolved ? front.dealt : front.unblocked}</b>
        <small>{resolved ? "Dealt" : "Unblocked"}</small>
      </span>
    </div>
  );
}

interface RankColumn {
  readonly pair: CombatPairing;
  readonly compact: boolean;
  readonly count: number;
}

const rankPriority = (p: CombatPairing): number =>
  p.blockers.length > 1 ||
  p.attacker.fallen ||
  p.blockers.some((b) => b.fallen) ||
  p.attacker.keywords.includes("Trample")
    ? 0
    : p.blocked || p.attacker.keywords.length || p.attacker.damage
      ? 1
      : 2;

function columnsOf(pairs: readonly CombatPairing[], dense: boolean, resolved: boolean): RankColumn[] {
  if (!dense) return pairs.map((pair) => ({ pair, compact: false, count: 1 }));
  const columns: RankColumn[] = [];
  const twins = new Map<string, number>();
  for (const pair of [...pairs].sort((a, b) => rankPriority(a) - rankPriority(b))) {
    const compact = rankPriority(pair) === 2;
    const c = pair.attacker;
    // A named target or a blocked or marked creature keeps its own pick target. Only identical ordinary
    // unblocked tokens can share a printed representative.
    const key = compact && c.token && !c.mark && !resolved ? JSON.stringify([c.name, c.image, c.stats]) : null;
    const index = key === null ? undefined : twins.get(key);
    if (index !== undefined) {
      const previous = columns[index]!;
      columns[index] = { ...previous, count: previous.count + 1 };
    } else {
      if (key !== null) twins.set(key, columns.length);
      columns.push({ pair, compact, count: 1 });
    }
  }
  return columns;
}

function Ranks({
  lanes,
  resolved,
  symbols,
  outgoing,
  plane,
  source,
}: {
  lanes: readonly Lane[];
  resolved: boolean;
  symbols: boolean;
  outgoing: boolean;
  plane?: CombatPlane | undefined;
  source: CombatCrest;
}): JSX.Element {
  const groups = new Map<CombatFront, CombatPairing[]>();
  for (const { front, pair } of lanes) groups.set(front, [...(groups.get(front) ?? []), pair]);
  const dense = symbols && lanes.length > 6;
  const wings = [...groups].map(([front, pairs]) => ({ front, columns: columnsOf(pairs, dense, resolved) }));
  if (outgoing) wings.sort((a, b) => a.front.seatOrder - b.front.seatOrder);
  const all = wings.flatMap((w) => w.columns);
  const units = all.reduce((n, c) => n + (c.compact ? 0 : Math.max(1, c.pair.blockers.length)), 0);
  return (
    <div
      class={`combat-rank-line${dense ? " dense" : ""}${outgoing && !plane ? " outgoing" : ""}`}
      style={{
        "--units": Math.max(1, units),
        "--compact-count": all.filter((c) => c.compact).length,
        "--column-count": all.length,
      }}
      data-front-count={wings.length}
    >
      {wings.map(({ front, columns }) => (
        <div
          class="combat-rank-wing"
          key={front.key}
          aria-label={front.target}
          style={plane ? { "--wing": `var(--seat-${front.crest.place})` } : undefined}
        >
          {plane === "banners" ? <PlaneBanner source={source} front={front} resolved={resolved} /> : null}
          {plane === "facing" ? <PlaneTarget front={front} resolved={resolved} /> : null}
          {!symbols && groups.size > 1 ? <span class="combat-divider">{front.target}</span> : null}
          <div class="combat-rank-cards">
            {columns.map(({ pair, compact, count }) => (
              <Column
                key={pair.attacker.id}
                pair={pair}
                resolved={resolved}
                symbols={symbols}
                compact={compact}
                plane={plane}
                front={front}
                count={count}
              />
            ))}
          </div>
          {plane === "crests" ? (
            <div class="plane-finish">
              <PlaneTarget front={front} resolved={resolved} />
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function Muster({ lanes, resolved }: { lanes: readonly Lane[]; resolved: boolean }): JSX.Element {
  return (
    <div
      class={`combat-muster-grid${lanes.length > 3 ? " two-rows" : ""}`}
      style={{ "--files": Math.min(3, lanes.length), "--lanes": lanes.length }}
    >
      {lanes.map(({ front, pair }) => (
        <div key={pair.attacker.id} class="combat-muster-file">
          {lanes.some((l) => l.front !== front) ? <span class="combat-destination">{front.target}</span> : null}
          <Column pair={pair} resolved={resolved} />
        </div>
      ))}
    </div>
  );
}

function Duel({ lanes, resolved }: { lanes: readonly Lane[]; resolved: boolean }): JSX.Element {
  const [selected, select] = useState<number | null>(null);
  const pair =
    lanes.find((l) => l.pair.attacker.id === selected) ??
    lanes.find((l) => l.pair.blockers.some((b) => b.fallen) || (l.pair.blocked && l.pair.dealt > 0)) ??
    lanes.find((l) => l.pair.blockers.length > 1 || l.pair.attacker.keywords.length > 0) ??
    lanes.find((l) => l.front.targetCard && l.pair.blockers.length) ??
    lanes[0]!;
  const groups = new Map<CombatFront, CombatPairing[]>();
  for (const lane of lanes) groups.set(lane.front, [...(groups.get(lane.front) ?? []), lane.pair]);
  return (
    <>
      <div class="combat-duel-stage" style={{ "--opponents": Math.max(1, pair.pair.blockers.length) }}>
        <div class="combat-duel-attacker">
          <Face card={pair.pair.attacker} />
          {pair.pair.attacker.keywords.length ? (
            <span class="combat-keyword">{pair.pair.attacker.keywords.join(" · ")}</span>
          ) : null}
        </div>
        <div class="combat-duel-bridge">
          <span class="combat-duel-arrow" aria-hidden="true" />
          <Signal pair={pair.pair} resolved={resolved} />
        </div>
        <div class="combat-duel-defender">
          <span class="combat-destination">{pair.front.target}</span>
          {pair.pair.blockers.length ? (
            <div class="combat-duel-blockers">
              {pair.pair.blockers.map((b) => (
                <Face key={b.id} card={b} />
              ))}
            </div>
          ) : (
            <span class="combat-duel-open">{pair.pair.blocked ? "Blocked" : "Unblocked"}</span>
          )}
        </div>
      </div>
      {lanes.length > 1 ? (
        <div class="combat-duel-strip" aria-label="Attackers">
          {[...groups].map(([front, pairs]) => (
            <div key={front.key} class="combat-duel-wing">
              {groups.size > 1 ? <span class="combat-divider">{front.target}</span> : null}
              <div>
                {pairs.map((p) => (
                  <button
                    type="button"
                    key={p.attacker.id}
                    aria-label={p.attacker.name}
                    aria-pressed={p === pair.pair}
                    onClick={() => select(p.attacker.id)}
                  >
                    {p.attacker.image ? <img src={p.attacker.image} alt="" /> : <span>{p.attacker.name}</span>}
                    {p.blocked ? <Icon kind="shield" /> : null}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}

function PositionedRanks({ view, send }: { view: CombatPrototypeView; send: Send }): JSX.Element {
  const declaration = view.declaration;
  const aim = declaration?.kind === "attack" ? declaration.target : null;
  const dense = view.fronts.reduce((n, f) => n + f.pairings.length, 0) > 6;
  const ranks = view.fronts.map((front) => ({ front, columns: columnsOf(front.pairings, dense, view.resolved) }));
  const columns = ranks.flatMap((f) => f.columns);
  const breaches = (p: CombatPairing) =>
    p.blocked && (p.dealt > 0 || (!view.resolved && p.attacker.keywords.includes("Trample")));
  const narrow = columns.filter((c) => c.compact).length;
  const units = columns.reduce((n, c) => n + (c.compact ? 0 : Math.max(1, c.pair.blockers.length)), 0);
  return (
    <section
      class={`combat-prototype combat-position${view.choosingBlocks ? " choosing-blocks" : ""}${declaration ? " declaring" : ""}`}
      aria-label="Combat"
      style={{
        "--rank-units": Math.max(1, units),
        "--rank-compact": narrow,
        "--rank-columns": Math.max(1, columns.length),
        "--rank-breaches": columns.filter((c) => breaches(c.pair)).length,
      }}
    >
      <button class="combat-close" type="button" aria-label="Dismiss combat" onClick={() => send({ t: "dismiss" })}>
        ✕
      </button>
      {declaration?.kind === "attack" ? (
        <div class="rank-aims" aria-label="Defenders">
          {view.fronts.some((f) => f.targetCard)
            ? view.fronts.map((front) => {
                const to = front.targetCard?.id ?? front.targetSeat;
                return to !== null ? (
                  <button
                    key={front.key}
                    type="button"
                    data-combat-card={front.targetCard?.id}
                    aria-pressed={aim === to}
                    onClick={() => send({ a: "attackAt", defender: to })}
                  >
                    {front.target}
                  </button>
                ) : null;
              })
            : null}
        </div>
      ) : null}
      <div class="rank-fronts">
        {ranks
          .filter((entry) => entry.columns.length)
          .map(({ front, columns: lanes }) => (
            <div
              class={`rank-front${!front.incoming && !view.outgoing ? " spectating" : ""}`}
              key={front.key}
              aria-label={front.target}
              data-rank-front={front.key}
            >
              <div class="rank-front-heading">
                {front.targetCard ? (
                  <div class="rank-walker" data-combat-card={front.targetCard.id}>
                    {front.targetCard.image ? <img src={front.targetCard.image} alt="" /> : null}
                    <span>{front.targetCard.name}</span>
                  </div>
                ) : ranks.length > 1 ? (
                  <span>{front.target}</span>
                ) : null}
              </div>
              <div
                class={`rank-lanes${view.outgoing ? " ascending" : ""}`}
                data-direction={view.outgoing ? "up" : "down"}
              >
                {lanes.map(({ pair, compact, count }) => {
                  const breach = breaches(pair);
                  return (
                    <div
                      key={pair.attacker.id}
                      class={`rank-lane${compact ? " compact" : ""}`}
                      data-attacker-count={count}
                      style={{
                        "--rank-blockers": Math.max(1, pair.blockers.length),
                        "--rank-breach": breach ? "34px" : "0px",
                      }}
                    >
                      <div class="rank-attacker">
                        <Face card={pair.attacker} symbols />
                      </div>
                      <div class={`rank-trajectory ${pair.blocked ? "blocked" : "unblocked"}`}>
                        {pair.blockers.length > 1 ? (
                          <span class="rank-staves">
                            {pair.blockers.map((b) => (
                              <RankArrow key={b.id} />
                            ))}
                          </span>
                        ) : (
                          <RankArrow />
                        )}
                        <RankMark pair={pair} resolved={view.resolved} count={count} />
                      </div>
                      {pair.blockers.length ? (
                        <div class="rank-blockers combat-blockers">
                          {pair.blockers.map((b) => (
                            <Face key={b.id} card={b} symbols />
                          ))}
                        </div>
                      ) : null}
                      {breach ? (
                        <div
                          class={`rank-breach${pair.dealt ? " connected" : " potential"}`}
                          aria-label={pair.dealt ? `${pair.dealt} damage through` : "Possible trample"}
                        >
                          <RankArrow />
                          <span>{pair.dealt ? `✦${pair.dealt}` : "?"}</span>
                        </div>
                      ) : null}
                      {pair.attacker.keywords.some((k) => k !== "Trample") ? (
                        <span class="rank-strike">
                          {pair.attacker.keywords.filter((k) => k !== "Trample").join(" · ")}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
      </div>
      {declaration?.available.length ? (
        <div class="rank-tray">
          <span>{declaration.kind === "attack" ? "Available attackers" : "Available blockers"}</span>
          <div class="rank-tray-cards">
            {declaration.available.map((card) => (
              <Face key={card.id} card={card} symbols />
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function CombatPrototype({ view, send }: { view: CombatPrototypeView; send: Send }): JSX.Element {
  const plane = view.design === "ranks" ? planeOf(view.arrows) : undefined;
  const symbols = view.design === "ranks" && view.arrows !== "today";
  const lanes = view.fronts.flatMap((front) => front.pairings.map((pair) => ({ front, pair })));
  const pageSize = view.design === "duel" ? 11 : 6;
  const pages = symbols ? 1 : Math.ceil(lanes.length / pageSize);
  const [wanted, setPage] = useState(0);
  const page = Math.min(wanted, pages - 1);
  const shown = symbols ? lanes : lanes.slice(page * pageSize, (page + 1) * pageSize);
  if (view.design === "ranks" && view.arrows === "red") return <PositionedRanks view={view} send={send} />;

  return (
    <section
      class={`combat-prototype ${view.design}${view.choosingBlocks ? " choosing-blocks" : ""}${symbols && !plane ? " with-directions" : ""}${plane ? ` combat-plane ${plane}` : ""}`}
      aria-label="Combat"
    >
      {symbols && !plane ? <div class="combat-direction-host" /> : null}
      <header class="combat-heading">
        {plane ? (
          plane === "banners" ? null : (
            <PlaneOrigin crest={view.crest} />
          )
        ) : symbols ? (
          <div class="combat-walker-targets">
            {view.fronts.flatMap((f) =>
              f.targetCard
                ? [
                    <div key={f.key} data-combat-destination={f.key}>
                      <Face card={f.targetCard} symbols />
                    </div>,
                  ]
                : [],
            )}
          </div>
        ) : (
          <>
            <span class="combat-heading-source">
              {view.step ?? `${view.source} ${view.source === "You" ? "attack" : "attacks"}`}
            </span>
            <div class="combat-targets">
              {view.fronts.map((f) => (
                <Target key={f.key} front={f} resolved={view.resolved} />
              ))}
            </div>
          </>
        )}
        <button class="combat-close" type="button" aria-label="Dismiss combat" onClick={() => send({ t: "dismiss" })}>
          ✕
        </button>
      </header>
      {view.design === "ranks" ? (
        <Ranks
          lanes={shown}
          resolved={view.resolved}
          symbols={symbols}
          outgoing={symbols && view.outgoing}
          plane={plane}
          source={view.crest}
        />
      ) : null}
      {view.design === "muster" ? <Muster lanes={shown} resolved={view.resolved} /> : null}
      {view.design === "duel" ? <Duel lanes={shown} resolved={view.resolved} /> : null}
      {pages > 1 ? (
        <nav class="combat-pager" aria-label="Combat pages">
          <button type="button" aria-label="Previous pairings" disabled={page === 0} onClick={() => setPage(page - 1)}>
            ‹
          </button>
          <span>
            {page * pageSize + 1}–{Math.min((page + 1) * pageSize, lanes.length)} / {lanes.length}
          </span>
          <button
            type="button"
            aria-label="Next pairings"
            disabled={page + 1 === pages}
            onClick={() => setPage(page + 1)}
          >
            ›
          </button>
        </nav>
      ) : null}
    </section>
  );
}
