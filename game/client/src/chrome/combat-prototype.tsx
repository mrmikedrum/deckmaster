// Throwaway combat directions, on the real table. The pointer-transparent faces are picked by the canvas gesture path.
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { Icon } from "./plates";
import type { Send } from "./send";
import type { CombatFighter, CombatFront, CombatPairing, CombatPrototypeView } from "./view";
import "./combat-prototype.css";

interface Lane {
  readonly pair: CombatPairing;
  readonly front: CombatFront;
}

function Face({ card }: { card: CombatFighter }): JSX.Element {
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
          {card.damage ? `${card.damage} damage` : ""}
          {card.damage && card.fallen ? " · " : ""}
          {card.fallen ? "Died" : ""}
        </span>
      ) : null}
    </div>
  );
}

function Signal({ pair, resolved }: { pair: CombatPairing; resolved: boolean }): JSX.Element {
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

function Column({ pair, resolved }: { pair: CombatPairing; resolved: boolean }): JSX.Element {
  return (
    <div
      class={`combat-column${pair.blockers.length ? " opposed" : ""}`}
      style={{ "--blockers": Math.max(1, pair.blockers.length) }}
    >
      <Face card={pair.attacker} />
      <div class="combat-joint">
        <Signal pair={pair} resolved={resolved} />
        {pair.attacker.keywords.length ? (
          <span class="combat-keyword">{pair.attacker.keywords.join(" · ")}</span>
        ) : null}
      </div>
      <div class="combat-blockers">
        {pair.blockers.map((b) => (
          <Face key={b.id} card={b} />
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

function Ranks({ lanes, resolved }: { lanes: readonly Lane[]; resolved: boolean }): JSX.Element {
  const groups = new Map<CombatFront, CombatPairing[]>();
  for (const { front, pair } of lanes) groups.set(front, [...(groups.get(front) ?? []), pair]);
  return (
    <div
      class="combat-rank-line"
      style={{ "--units": lanes.reduce((n, { pair }) => n + Math.max(1, pair.blockers.length), 0) }}
    >
      {[...groups].map(([front, pairs]) => (
        <div class="combat-rank-wing" key={front.key}>
          {groups.size > 1 ? <span class="combat-divider">{front.target}</span> : null}
          <div class="combat-rank-cards">
            {pairs.map((p) => (
              <Column key={p.attacker.id} pair={p} resolved={resolved} />
            ))}
          </div>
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

export function CombatPrototype({ view, send }: { view: CombatPrototypeView; send: Send }): JSX.Element {
  const lanes = view.fronts.flatMap((front) => front.pairings.map((pair) => ({ front, pair })));
  const pageSize = view.design === "duel" ? 11 : 6;
  const pages = Math.ceil(lanes.length / pageSize);
  const [wanted, setPage] = useState(0);
  const page = Math.min(wanted, pages - 1);
  const shown = lanes.slice(page * pageSize, (page + 1) * pageSize);

  return (
    <section
      class={`combat-prototype ${view.design}${view.choosingBlocks ? " choosing-blocks" : ""}`}
      aria-label="Combat"
    >
      <header class="combat-heading">
        <span class="combat-heading-source">
          {view.step ?? `${view.source} ${view.source === "You" ? "attack" : "attacks"}`}
        </span>
        <div class="combat-targets">
          {view.fronts.map((f) => (
            <Target key={f.key} front={f} resolved={view.resolved} />
          ))}
        </div>
        <button class="combat-close" type="button" aria-label="Dismiss combat" onClick={() => send({ t: "dismiss" })}>
          ✕
        </button>
      </header>
      {view.design === "ranks" ? <Ranks lanes={shown} resolved={view.resolved} /> : null}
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
