package deckmaster.engine;

import forge.ai.simulation.GameCopier;
import forge.game.CardTraitBase;
import forge.game.Game;
import forge.game.GameEntity;
import forge.game.card.Card;
import forge.game.phase.PhaseType;
import forge.game.player.Player;
import forge.game.spellability.SpellAbility;
import forge.game.zone.ZoneType;
import forge.util.AITimeoutTracker;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** A copy can contribute an outcome only. It never carries the live validation service. */
final class CombatPosition {
    private static final List<ZoneType> ZONES = List.of(
        ZoneType.Battlefield, ZoneType.Command, ZoneType.Graveyard, ZoneType.Exile, ZoneType.Hand, ZoneType.Library
    );

    static DraftPreview.Captured capture(Game game, Player viewer, Player defender, List<CombatDraft.Edge> picks,
                                         Map<String, Object> result) {
        result.put("forecastUnavailable", true);
        if (!supported(game) || !((List<?>) result.get("costs")).isEmpty()) {
            return deadline -> result;
        }
        try {
            var view = viewer.getView();
            Set<Integer> visible = new HashSet<>();
            for (Card card : game.getCardsIn(ZONES)) {
                if (card.getView().canBeShownTo(view) && card.getView().canFaceDownBeShownTo(view)) {
                    visible.add(card.getId());
                }
            }
            Signature live = signature(game, visible);
            if (live == null) {
                return deadline -> result;
            }
            GameCopier copier = new GameCopier(game).publicOnly(card -> visible.contains(card.getId()));
            Game copy = copier.makeCopy();
            if (!live.equals(signature(copy, visible))) {
                return deadline -> result;
            }
            var pairs = picks.stream().map(e -> new CombatDraft.Edge(copier.find(e.card()), copier.find(e.to()))).toList();
            Player seat = defender == null ? null : copier.find(defender);
            boolean ahead = copy.getPhaseHandler().is(PhaseType.COMBAT_BEGIN);
            return deadline -> forecast(copy, seat, pairs, ahead, result, deadline);
        } catch (AITimeoutTracker.Expired timeout) {
            result.put("limited", true);
            result.put("limitReason", "time");
            return deadline -> result;
        } catch (RuntimeException error) {
            System.err.println("Combat position unavailable: " + error.getClass().getSimpleName());
            return deadline -> result;
        }
    }

    private static Map<String, Object> forecast(Game copy, Player defender, List<CombatDraft.Edge> pairs,
                                                boolean ahead, Map<String, Object> result, long budgetNanos) {
        Object budget = AITimeoutTracker.arm(System.nanoTime() + budgetNanos, true);
        try {
            var projection = CombatForecast.onCopy(copy, defender, pairs, ahead);
            if (projection != null) {
                result.remove("forecastUnavailable");
                result.put("outcome", projection);
            }
        } catch (AITimeoutTracker.Expired timeout) {
            result.put("limited", true);
            result.put("limitReason", "time");
        } finally {
            AITimeoutTracker.disarm(budget);
        }
        return result;
    }

    private static boolean supported(Game game) {
        return game.getStack().isEmpty() && !game.getStack().hasSimultaneousStackEntries()
                && !game.getTriggerHandler().hasDelayedTriggers()
                && !game.getCardsIn(ZoneType.Battlefield).anyMatch(Card::isFaceDown)
                && game.getPlayers().stream().noneMatch(p ->
                        p.getTheRing() != null || p.getRingBearer() != null || p.getNumRingTemptedYou() != 0
                                || p.getDeclaresAttackers() != null || p.getDeclaresBlockers() != null
                                || !p.getManaPool().isEmpty());
    }

    private record Signature(Map<Integer, CardState> cards, List<List<Integer>> orderedZones,
                             List<PlayerState> players, List<Activation> activations,
                             Integer monarch, Integer initiative, Boolean day) {}

    private record PlayerState(int id, int life, Object counters, List<Integer> attackedLast, int ventured,
                               List<String> dungeons, boolean blessing) {}

    private record Activation(int source, Integer player, boolean loyalty, Map<String, String> parameters) {
        static Activation of(SpellAbility ability) {
            return new Activation(ability.getHostCard().getId(), id(ability.getActivatingPlayer()),
                    ability.isPwAbility(), ability.getMapParams());
        }
    }

    private static Signature signature(Game game, Set<Integer> visible) {
        Map<Integer, CardState> cards = new HashMap<>();
        for (Card card : game.getCardsIn(ZONES)) {
            AITimeoutTracker.check();
            if (visible.contains(card.getId())) {
                CardState state = CardState.of(card, visible);
                if (state == null) {
                    return null;
                }
                cards.put(card.getId(), state);
            }
        }
        var players = game.getPlayers().stream().map(p -> new PlayerState(p.getId(), p.getLife(), p.getCounters(),
                p.getAttackedPlayersMyLastTurn().stream().map(Player::getId).toList(), p.getVenturedThisTurn(),
                p.getCompletedDungeons().stream().map(Card::getName).toList(), p.hasBlessing())).toList();
        var activated = game.getStack().getAbilityActivatedThisTurn().stream()
                .filter(sa -> !sa.isManaAbility()).map(Activation::of).toList();
        var ordered = List.of(ZoneType.Library, ZoneType.Graveyard).stream()
                .map(zone -> game.getCardsIn(zone).stream().map(Card::getId).toList()).toList();
        return new Signature(cards, ordered, players, activated, id(game.getMonarch()), id(game.getHasInitiative()),
                game.getDayTime());
    }

    private record CardState(ZoneType zone, String name, int owner, int controller, String type, int color,
                             int power, int toughness, int damage, Object counters, boolean tapped, boolean sick,
                             List<String> keywords, int extraBlocks, boolean blocksAny, List<Integer> mustBlock,
                             Integer attachedTo, int loyaltyUses, Map<String, Object> choices, List<Object> remembered,
                             List<Map<String, String>> statics, List<Map<String, String>> triggers,
                             List<Map<String, String>> replacements) {
        static CardState of(Card card, Set<Integer> visible) {
            if (card.hasChosenNumber() && !card.getChosenNumber().toString().equals(card.getView().getChosenNumber())) {
                return null;
            }
            var remembered = new ArrayList<>();
            for (Object object : card.getRemembered()) {
                if (object instanceof Card c && !visible.contains(c.getId())) {
                    return null;
                }
                if (object instanceof GameEntity gameObject) {
                    remembered.add(List.of(object instanceof Card, gameObject.getId()));
                } else if (object instanceof String || object instanceof Number || object instanceof Boolean) {
                    remembered.add(object);
                } else {
                    return null;
                }
            }
            var chosen = new HashMap<String, Object>();
            var colors = new ArrayList<String>();
            card.getChosenColors().forEach(colors::add);
            chosen.put("colors", colors);
            chosen.put("number", card.getChosenNumber());
            chosen.put("type", card.getChosenType());
            chosen.put("type2", card.getChosenType2());
            chosen.put("mode", card.getChosenMode());
            chosen.put("sector", card.getChosenSector());
            chosen.put("direction", card.getChosenDirection());
            chosen.put("evenOdd", card.getChosenEvenOdd());
            chosen.put("room", card.getCurrentRoom());
            chosen.put("names", card.getNamedCards());
            chosen.put("player", id(card.getChosenPlayer()));
            chosen.put("cards", card.getChosenCards().stream().map(Card::getId).toList());
            if (card.getChosenCards().stream().anyMatch(c -> !visible.contains(c.getId()))) {
                return null;
            }
            return new CardState(card.getZone().getZoneType(), card.getName(), card.getOwner().getId(),
                    card.getController().getId(), card.getType().toString(), card.getColor().getColor(),
                    card.getNetPower(), card.getNetToughness(), card.getDamage(), card.getCounters(),
                    card.isTapped(), card.isSick(), card.getKeywords().stream().map(k -> k.getOriginal()).sorted().toList(),
                    card.canBlockAdditional(), card.canBlockAny(),
                    card.getMustBlockCards().stream().map(Card::getId).sorted().toList(), id(card.getEntityAttachedTo()),
                    card.getPlaneswalkerAbilityActivated(), chosen, remembered,
                    card.getStaticAbilities().stream().map(CardTraitBase::getMapParams).toList(),
                    card.getTriggers().stream().map(CardTraitBase::getMapParams).toList(),
                    card.getReplacementEffects().stream().map(CardTraitBase::getMapParams).toList());
        }
    }

    private static Integer id(GameEntity object) {
        return object == null ? null : object.getId();
    }
}
