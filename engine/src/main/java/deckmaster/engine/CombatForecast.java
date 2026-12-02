package deckmaster.engine;

import com.google.common.eventbus.Subscribe;
import forge.ai.PlayerControllerAi;
import forge.ai.simulation.GameCopier;
import forge.game.Game;
import forge.game.GameEntity;
import forge.game.card.Card;
import forge.game.card.CardCollectionView;
import forge.game.card.CardView;
import forge.game.combat.Combat;
import forge.game.combat.CombatUtil;
import forge.game.event.GameEvent;
import forge.game.event.GameEventAttackersDeclared;
import forge.game.event.GameEventBlockersDeclared;
import forge.game.event.GameEventCardChangeZone;
import forge.game.event.GameEventSpellAbilityCast;
import forge.game.phase.PhaseHandler;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.player.PlayerView;
import forge.game.zone.ZoneType;
import forge.util.AITimeoutTracker;

import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Play a declaration through Forge's own turn-based actions on a disposable game. */
final class CombatForecast {
    record Result(boolean declared, Map<String, Object> outcome) {}

    private final Game game;
    private final Player defender;
    private final List<CombatDraft.Edge> edges;
    private final CombatFacts facts = new CombatFacts();
    private final Set<Integer> participants = new LinkedHashSet<>();
    private final Set<Integer> died = new HashSet<>();
    private final Set<Integer> publicCards = new HashSet<>();
    private boolean triedAttack;
    private boolean declared;
    private boolean hidden;
    private boolean stacked;

    private CombatForecast(Game game, Player defender, List<CombatDraft.Edge> edges) {
        this.game = game;
        this.defender = defender;
        this.edges = edges;
        game.getCardsIn(ZoneType.Battlefield).forEach(card -> publicCards.add(card.getId()));
    }

    static Result play(Game live, Player defender, List<CombatDraft.Edge> draft, boolean ahead, boolean outcome) {
        Object limit = AITimeoutTracker.arm(System.nanoTime() + 2_000_000_000L, false);
        try {
            // A preview must neither consume the live sequence nor disclose a future live random choice.
            return SeededRandom.isolated(() -> {
                // Search trials fork a position whose hidden cards have already been replaced.
                GameCopier copier = new GameCopier(live).publicOnly(card -> true);
                Game game = copier.makeCopy();
                Player seat = defender == null ? null : copier.find(defender);
                var edges = draft.stream().map(p -> new CombatDraft.Edge(copier.find(p.card()), copier.find(p.to()))).toList();
                return new CombatForecast(game, seat, edges).run(ahead, outcome);
            });
        } catch (AITimeoutTracker.Expired expired) {
            throw expired;
        } catch (RuntimeException error) {
            System.err.println("Combat forecast unavailable: " + error.getClass().getSimpleName());
            return new Result(false, null);
        } finally {
            AITimeoutTracker.disarm(limit);
        }
    }

    static Result onCopy(Game game, Player defender, List<CombatDraft.Edge> draft, boolean ahead, boolean outcome) {
        try {
            return new CombatForecast(game, defender, draft).run(ahead, outcome);
        } catch (AITimeoutTracker.Expired expired) {
            throw expired;
        } catch (RuntimeException error) {
            System.err.println("Combat forecast unavailable: " + error.getClass().getSimpleName());
            return new Result(false, null);
        }
    }

    private Result run(boolean ahead, boolean outcome) {
        AITimeoutTracker.check();
        List<Player> players = List.copyOf(game.getPlayers());
        Map<Player, Integer> life = new LinkedHashMap<>();
        Map<Player, Integer> poison = new LinkedHashMap<>();
        for (Player p : players) {
            life.put(p, p.getLife());
            poison.put(p, p.getPoisonCounters());
            p.dangerouslySetController(new PlayerControllerAi(game, p, p.getLobbyPlayer()) {
                @Override
                public void reveal(CardCollectionView cards, ZoneType zone, Player owner, String message, boolean suffix) {
                    hidden |= zone != null && zone.isHidden();
                }

                @Override
                public void reveal(List<CardView> cards, ZoneType zone, PlayerView owner, String message, boolean suffix) {
                    hidden |= zone != null && zone.isHidden();
                }

                @Override
                public void declareAttackers(Player attacker, Combat combat) {
                    if (triedAttack) {
                        throw new Unavailable();
                    }
                    combat.getAttackers().forEach(combat::removeFromCombat);
                    edges.forEach(edge -> combat.addAttacker(edge.card(), edge.to()));
                    // PhaseHandler can ask again if a cost changes the legal declaration. A projection can't
                    // collect a revised draft, so terminate this branch instead of replaying the same answer.
                    triedAttack = true;
                }

                @Override
                public void declareBlockers(Player defending, Combat combat) {
                    if (defending.equals(defender)) {
                        edges.forEach(edge -> combat.addBlocker((Card) edge.to(), edge.card()));
                    } else if (defender != null && CombatUtil.validateBlocks(combat, defending) != null) {
                        super.declareBlockers(defending, combat);
                    }
                }
            });
        }
        collectParticipants(game.getCombat());
        edges.forEach(edge -> participants.add(edge.card().getId()));
        facts.observe(game, null);
        game.subscribeToEvents(this);

        PhaseHandler ph = game.getPhaseHandler();
        try {
            if (defender != null) {
                ph.devResumeBlockers(defender);
            } else if (ahead) {
                ph.devAdvanceToPhaseBeforePriority(PhaseType.COMBAT_DECLARE_ATTACKERS, this::checkBoundary);
            } else {
                game.getStack().freezeStack(null);
                ph.devDeclareAttackers();
                game.getStack().unfreezeStack();
            }
            if (!outcome) {
                return new Result(declared, null);
            }
            ph.devAdvanceToPhaseBeforePriority(PhaseType.COMBAT_DAMAGE, this::checkBoundary);
        } catch (Unavailable stop) {
            return new Result(declared, null);
        }
        if (hidden || !declared) {
            return new Result(declared, null);
        }
        var hits = facts.published().hits();
        var playerRows = players.stream().map(p -> Map.of(
                "player", p.getName(),
                "damage", hits.stream().filter(h -> p.getName().equals(h.target().player())).mapToInt(CombatFacts.Hit::amount).sum(),
                "life", p.getLife() - life.get(p),
                "poison", p.getPoisonCounters() - poison.get(p))).toList();
        var creatures = participants.stream().filter(publicCards::contains).map(id -> {
            Card card = game.findById(id);
            ZoneType zone = card == null || card.getZone() == null ? null : card.getZone().getZoneType();
            return Map.of("card", id, "died", died.contains(id), "zone",
                    zone == null ? "gone" : zone.isHidden() ? "hidden" : zone.name());
        }).toList();
        var publicHits = facts.published().damage().stream().filter(hit -> publicCards.contains(hit.get("source"))
                && publicEntity(hit.get("target")) && publicEntity(hit.get("defender"))).toList();
        return new Result(true, Map.of(
                "ifUnblocked", defender == null,
                "players", playerRows,
                "creatures", creatures,
                "damage", publicHits,
                "assumptions", List.of("No new spells or voluntary activations.",
                        "The forecast ends if an ability goes on the stack.",
                        "Forge pays declaration costs and assigns damage.",
                        defender == null ? "Assumes no blockers." : "Later defenders block only if required, with Forge choosing.",
                        "Random choices use a separate sample.")));
    }

    private boolean publicEntity(Object entity) {
        return !(entity instanceof Integer id) || publicCards.contains(id);
    }

    @Subscribe
    public void observe(GameEvent event) {
        if (event instanceof GameEventSpellAbilityCast) {
            stacked = true;
        }
        facts.observe(game, event);
        Combat combat = game.getCombat();
        if (event instanceof GameEventAttackersDeclared && defender == null) {
            declared = edges.stream().allMatch(p -> p.to().equals(combat.getDefenderByAttacker(p.card())));
        }
        if (event instanceof GameEventBlockersDeclared blocks) {
            collectParticipants(combat);
            if (defender != null && blocks.defendingPlayer().getId() == defender.getId()) {
                declared = edges.stream().allMatch(p -> combat.isBlocking(p.card(), (Card) p.to()));
            }
        }
        if (event instanceof GameEventCardChangeZone move) {
            ZoneType before = move.from() == null ? null : move.from().zoneType();
            ZoneType after = move.to() == null ? null : move.to().zoneType();
            if (before == ZoneType.Battlefield && after == ZoneType.Graveyard) {
                died.add(move.card().getId());
            }
            hidden |= before != null && before.isHidden();
        }
    }

    private void collectParticipants(Combat combat) {
        if (combat != null) {
            combat.getAttackers().forEach(c -> participants.add(c.getId()));
            combat.getAllBlockers().forEach(c -> participants.add(c.getId()));
        }
    }

    private void checkBoundary() {
        AITimeoutTracker.check();
        checkStack();
        if (!game.isGameOver()) {
            game.getAction().checkStateEffects(false, new HashSet<>());
            game.getTriggerHandler().runWaitingTriggers();
        }
        checkStack();
    }

    private void checkStack() {
        if (hidden || stacked || !game.getStack().isEmpty() || game.getStack().hasSimultaneousStackEntries()) {
            throw new Unavailable();
        }
    }

    private static final class Unavailable extends RuntimeException {}
}
