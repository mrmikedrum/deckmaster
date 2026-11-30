// Ranks prototypes whose marks belong entirely to the focus. No coordinates from the table.
import type { JSX } from "preact";
import { Icon } from "./plates";
import type { CombatArrows, CombatCrest, CombatFront, CombatPairing, CombatPlane } from "./view";
import "./combat-plane.css";

export const planeOf = (value: CombatArrows): CombatPlane | undefined =>
  value === "crests" || value === "facing" || value === "banners" ? value : undefined;

function Portrait({ crest }: { crest: CombatCrest }): JSX.Element {
  return (
    <span class="plane-portrait" style={{ "--portrait-ink": `var(--seat-${crest.place})` }}>
      {crest.portrait ? <img src={crest.portrait} alt="" /> : <span aria-hidden="true">◆</span>}
    </span>
  );
}

function Arrow({ className = "" }: { className?: string }): JSX.Element {
  return <i class={`plane-arrow ${className}`} aria-hidden="true" />;
}

export function PlaneOrigin({ crest }: { crest: CombatCrest }): JSX.Element {
  return (
    <div class="plane-origin" aria-label={`Attacker: ${crest.name}`} style={{ "--wing": `var(--seat-${crest.place})` }}>
      <Portrait crest={crest} />
      <Arrow />
    </div>
  );
}

export function PlaneTarget({ front, resolved }: { front: CombatFront; resolved: boolean }): JSX.Element {
  const amount = resolved ? front.dealt : front.unblocked;
  return (
    <div
      class={`plane-target${front.targetCard ? " walker" : ""}`}
      aria-label={`${front.target}: ${amount} ${resolved ? "dealt" : "unblocked power"}`}
    >
      {front.targetCard?.image ? (
        <div class="plane-walker" data-combat-card={front.targetCard.id}>
          <img src={front.targetCard.image} alt={front.targetCard.name} />
        </div>
      ) : (
        <Portrait crest={front.crest} />
      )}
      <span class="plane-life" aria-label={front.targetCard ? "Loyalty" : "Life"}>
        {front.targetCard ? front.targetCard.stats : front.crest.life}
      </span>
      <span class="plane-total">
        <Icon kind="power" />
        <b>{amount}</b>
        <span aria-hidden="true">{resolved ? "✦" : "›"}</span>
      </span>
    </div>
  );
}

export function PlaneBanner({
  source,
  front,
  resolved,
}: {
  source: CombatCrest;
  front: CombatFront;
  resolved: boolean;
}): JSX.Element {
  return (
    <div class="plane-banner" aria-label={`From ${source.name} to ${front.target}`}>
      <Portrait crest={source} />
      <Arrow />
      <PlaneTarget front={front} resolved={resolved} />
    </div>
  );
}

export function FlowJoint({
  pair,
  front,
  plane,
  resolved,
  count,
}: {
  pair: CombatPairing;
  front: CombatFront;
  plane: CombatPlane;
  resolved: boolean;
  count: number;
}): JSX.Element {
  const through = pair.blocked && pair.dealt > 0;
  const possible = pair.blocked && !resolved && pair.attacker.keywords.includes("Trample");
  const marker = front.targetCard ? "◇" : (["●", "■", "◆", "⬢"][front.seatOrder] ?? "●");
  const amount = resolved ? pair.dealt : Math.max(0, Number(pair.attacker.stats?.split("/")[0] ?? 0));
  return (
    <span
      class={`plane-joint${pair.blocked ? " intercepted" : " open"}`}
      aria-label={pair.blocked ? "Blocked" : `${amount} ${resolved ? "dealt" : "unblocked power"}`}
    >
      <Arrow />
      <span class="plane-lane-mark">
        <Icon kind={pair.blocked ? "shield" : "power"} />
        {pair.blocked ? pair.blockers.length > 1 ? <b>{pair.blockers.length}</b> : null : <b>{amount}</b>}
        {count > 1 ? (
          <b class="plane-copies" aria-label={`${count} identical attackers`}>
            ×{count}
          </b>
        ) : null}
        {plane === "facing" && !pair.blocked ? (
          <span class="plane-lane-crest" aria-hidden="true">
            {marker}
          </span>
        ) : null}
      </span>
      {possible || through ? (
        <span
          class={`plane-trample${possible ? " possible" : ""}`}
          aria-label={possible ? "Possible trample" : `${pair.dealt} trample damage through`}
        >
          {possible ? (
            "Trample"
          ) : (
            <>
              <span aria-hidden="true">✦</span>
              <b>{pair.dealt}</b>
            </>
          )}
        </span>
      ) : null}
    </span>
  );
}
