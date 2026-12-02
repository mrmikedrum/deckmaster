package deckmaster.engine;

import forge.ai.simulation.GameCopier;
import forge.game.Game;
import forge.game.GameEntity;
import forge.game.GameObject;
import forge.game.IEntityMap;
import forge.game.card.Card;
import forge.game.combat.Combat;
import forge.game.combat.CombatUtil;
import forge.game.cost.Cost;
import forge.game.player.Player;
import forge.game.phase.PhaseType;
import forge.game.zone.ZoneType;
import forge.util.AITimeoutTracker;

import java.util.ArrayList;
import java.util.BitSet;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;

/** An attack or block editor, backed by Forge's pair restrictions and whole-declaration validators. */
final class CombatDraft implements DraftPreview {
    record Edge(Card card, GameEntity to) {}
    private record Edit(int add, Integer remove) {}
    private record Characteristics(String type, int power, int toughness, List<String> keywords) {
        static Characteristics of(Card card) {
            return new Characteristics(card.getType().toString(), card.getNetPower(), card.getNetToughness(),
                    card.getKeywords().stream().map(k -> k.getOriginal()).sorted().toList());
        }
    }

    private final Combat live;
    private final Player defender;
    private final List<Edge> edges;
    private final Game game;
    private final IEntityMap identity;
    private final boolean forecastAllowed;
    private final boolean boardMatches;
    private final Player viewer;

    CombatDraft(Combat live, Player defender, List<Edge> edges, Player viewer) {
        this(live, defender, edges, viewer, true, true);
    }

    private CombatDraft(Combat live, Player defender, List<Edge> edges, Player viewer, boolean forecastAllowed,
                        boolean boardMatches) {
        this.forecastAllowed = forecastAllowed;
        this.boardMatches = boardMatches;
        this.live = live;
        this.defender = defender;
        this.edges = edges;
        this.viewer = viewer;
        game = live.getAttackingPlayer().getGame();
        identity = new IEntityMap() {
            @Override public Game getGame() { return game; }
            @Override public GameObject map(GameObject object) { return object; }
        };
    }

    @Override
    public Captured capture() {
        return SeededRandom.isolated(() -> {
            boolean publicBoard = game.getStack().isEmpty() && !game.getStack().hasSimultaneousStackEntries()
                    && !game.getCardsIn(ZoneType.Battlefield).anyMatch(Card::isFaceDown);
            // The Ring's command card copies, but its player links and effects assigning declarations do not.
            boolean supportedPlayers = game.getPlayers().stream().noneMatch(p ->
                    p.getTheRing() != null || p.getRingBearer() != null || p.getNumRingTemptedYou() != 0
                            || p.getDeclaresAttackers() != null || p.getDeclaresBlockers() != null);
            var view = viewer.getView();
            GameCopier copier = new GameCopier(game).publicOnly(card ->
                    card.getView().canBeShownTo(view) && card.getView().canFaceDownBeShownTo(view));
            Game copy = copier.makeCopy();
            var pairs = edges.stream().map(e -> new Edge(copier.find(e.card()), copier.find(e.to()))).toList();
            Player seat = defender == null ? null : copier.find(defender);
            boolean matches = supportedPlayers && !game.getTriggerHandler().hasDelayedTriggers()
                    && board(game).equals(board(copy));
            return new CombatDraft(copy.getCombat(), seat, pairs, copier.find(viewer), publicBoard && matches, matches)::inspect;
        });
    }

    private static Map<Integer, Characteristics> board(Game game) {
        return game.getCardsIn(ZoneType.Battlefield).stream()
                .collect(Collectors.toMap(Card::getId, Characteristics::of));
    }

    private boolean attacking() {
        return defender == null;
    }

    private String shape(List<Integer> picks) {
        return picks.stream().anyMatch(n -> n < 1 || n > edges.size()) || new HashSet<>(picks).size() != picks.size()
                ? "Choose each offered pair at most once." : null;
    }

    private boolean canAdd(Combat combat, Edge edge) {
        if (!attacking()) {
            return CombatUtil.canBlock((Card) edge.to(), edge.card(), combat);
        }
        if (combat.isAttacking(edge.card()) || !CombatUtil.canAttack(edge.card(), edge.to())) {
            return false;
        }
        Map<Card, GameEntity> attacks = new LinkedHashMap<>(combat.getAttackersAndDefenders());
        attacks.put(edge.card(), edge.to());
        return combat.getAttackConstraints().getGlobalRestrictions().isLegal(attacks);
    }

    private void add(Combat combat, Edge edge) {
        if (attacking()) {
            combat.addAttacker(edge.card(), edge.to());
        } else {
            combat.addBlocker((Card) edge.to(), edge.card());
        }
    }

    private void remove(Combat combat, Edge edge) {
        if (attacking()) {
            combat.removeFromCombat(edge.card());
        } else {
            combat.removeBlockAssignment((Card) edge.to(), edge.card());
        }
    }

    void apply(Combat combat, List<Integer> picks) {
        for (int pick : picks) {
            add(combat, edges.get(pick - 1));
        }
    }

    private String addDraft(Combat combat, List<Integer> picks) {
        for (int pick : picks) {
            AITimeoutTracker.check();
            Edge edge = edges.get(pick - 1);
            if (!canAdd(combat, edge)) {
                return edge.card().getName() + (attacking() ? " can't attack " : " can't block ") + edge.to().getName()
                        + " in this declaration.";
            }
            add(combat, edge);
        }
        return null;
    }

    private String validate(Combat combat) {
        if (attacking()) {
            return CombatUtil.validateAttackers(combat) ? null : "This declaration doesn't meet Forge's attack requirements.";
        }
        String issue = CombatUtil.validateBlocks(combat, defender);
        if (issue != null) {
            for (Card attacker : combat.getAttackers()) {
                int count = combat.getBlockers(attacker).size();
                int minimum = CombatUtil.getMinNumBlockersForAttacker(attacker, defender);
                if (count > 0 && count < minimum && issue.startsWith(attacker + " cannot be blocked with")) {
                    int more = minimum - count;
                    return attacker.getName() + " needs " + (more == 1 ? "one more blocker." : more + " more blockers.");
                }
            }
        }
        return issue;
    }

    private List<String> costs(List<Integer> picks) {
        List<String> costs = new ArrayList<>();
        for (int pick : picks) {
            AITimeoutTracker.check();
            Edge edge = edges.get(pick - 1);
            Cost cost = attacking() ? CombatUtil.getAttackCost(game, edge.card(), edge.to())
                    : CombatUtil.getBlockCost(game, edge.card(), (Card) edge.to());
            if (cost != null) {
                costs.add(edge.card().getName() + " → " + edge.to().getName() + " (" + cost + ")");
            }
        }
        return costs;
    }

    @Override
    public String problem(List<Integer> picks) {
        String issue = shape(picks);
        if (issue != null) {
            return issue;
        }
        Combat scratch = new Combat(live, identity);
        issue = addDraft(scratch, picks);
        // Scratch assignments reference the live cards and players. Forge pays costs when it
        // processes the accepted declaration through its normal turn-based action.
        return issue == null ? validate(scratch) : issue;
    }

    private Map<String, Object> inspect(List<Integer> picks, long searchNanos, long forecastNanos) {
        String issue = shape(picks);
        if (issue != null) {
            throw new IllegalArgumentException(issue);
        }
        if (!boardMatches) {
            Set<Integer> selected = Set.copyOf(picks);
            return Map.of("committable", false, "validationUnverified", true, "forecastUnavailable", true,
                    "reason", "Forge will check this declaration on the live board.",
                    "available", List.of(), "unverified", java.util.stream.IntStream.rangeClosed(1, edges.size())
                            .filter(n -> !selected.contains(n)).boxed().toList(),
                    "costs", List.of(), "limited", false);
        }
        Combat scratch = new Combat(live, identity);
        issue = addDraft(scratch, picks);
        List<Integer> available = new ArrayList<>();
        List<Integer> unverified = new ArrayList<>();
        Map<Integer, List<Integer>> allAttack = new LinkedHashMap<>();
        List<String> costs = costs(picks);
        String limitReason = null;
        if (issue == null) {
            issue = validate(scratch);
            BitSet chosen = new BitSet(edges.size());
            picks.forEach(n -> chosen.set(n - 1));
            Map<Card, Integer> assigned = new LinkedHashMap<>();
            if (attacking()) {
                picks.forEach(n -> assigned.put(edges.get(n - 1).card(), n));
            }
            List<Edit> eligible = new ArrayList<>();
            for (int i = 0; i < edges.size(); i++) {
                AITimeoutTracker.check();
                if (chosen.get(i)) {
                    continue;
                }
                Edge edge = edges.get(i);
                Integer previous = assigned.get(edge.card());
                if (previous != null) {
                    remove(scratch, edges.get(previous - 1));
                }
                if (canAdd(scratch, edge)) {
                    eligible.add(new Edit(i + 1, previous));
                }
                if (previous != null) {
                    add(scratch, edges.get(previous - 1));
                }
            }

            long deadline = System.nanoTime() + searchNanos;
            Object budget = AITimeoutTracker.arm(deadline, true);
            Completion search = new Completion();
            int checked = 0;
            try {
                for (; checked < eligible.size(); checked++) {
                    Edit edit = eligible.get(checked);
                    List<Integer> draft = new ArrayList<>(picks);
                    if (edit.remove() != null) {
                        draft.remove(edit.remove());
                        chosen.clear(edit.remove() - 1);
                        remove(scratch, edges.get(edit.remove() - 1));
                    }
                    if (search.with(scratch, chosen, draft, edit.add() - 1)) {
                        available.add(edit.add());
                    }
                    if (edit.remove() != null) {
                        chosen.set(edit.remove() - 1);
                        add(scratch, edges.get(edit.remove() - 1));
                    }
                }
            } catch (AITimeoutTracker.Expired | SearchLimit limit) {
                limitReason = limit instanceof SearchLimit ? "depth" : "time";
                eligible.subList(checked, eligible.size()).forEach(edit -> unverified.add(edit.add()));
            } finally {
                AITimeoutTracker.disarm(budget);
            }
            if (attacking() && searchNanos > 0) {
                Object bulkBudget = AITimeoutTracker.arm(System.nanoTime() + searchNanos, true);
                try {
                    List<Integer> possible = new ArrayList<>(available);
                    possible.addAll(unverified);
                    possible.removeIf(n -> assigned.containsKey(edges.get(n - 1).card()));
                    largestAttacks(picks, possible, allAttack);
                } catch (AITimeoutTracker.Expired | SearchLimit ignored) {
                    // Without a proved maximum, the client asks the player to choose attackers individually.
                    if (limitReason == null) {
                        limitReason = ignored instanceof SearchLimit ? "depth" : "time";
                    }
                } finally {
                    AITimeoutTracker.disarm(bulkBudget);
                }
            }
        }

        Map<String, Object> out = new LinkedHashMap<>();
        boolean paymentUnverified = false;
        if (issue == null) {
            Object budget = AITimeoutTracker.arm(System.nanoTime() + forecastNanos, true);
            try {
                CombatForecast.Result result = forecastAllowed || !costs.isEmpty()
                        ? finish(picks, forecastAllowed) : new CombatForecast.Result(false, null);
                if (!result.declared() && !costs.isEmpty()) {
                    issue = "Forge could not verify payment for this declaration.";
                } else if (result.outcome() != null) {
                    out.put("outcome", result.outcome());
                } else {
                    out.put("forecastUnavailable", true);
                }
            } catch (AITimeoutTracker.Expired timeout) {
                out.put("forecastUnavailable", true);
                limitReason = "time";
                paymentUnverified = !costs.isEmpty();
                if (paymentUnverified) {
                    issue = "Payment is unverified. Forge will check it when you declare.";
                }
            } finally {
                AITimeoutTracker.disarm(budget);
            }
        }
        out.put("committable", issue == null);
        if (paymentUnverified) {
            out.put("paymentUnverified", true);
        }
        if (issue != null) {
            out.put("reason", issue);
        }
        out.put("available", available);
        out.put("unverified", unverified);
        if (attacking()) {
            out.put("allAttack", allAttack);
        }
        out.put("costs", costs);
        out.put("limited", limitReason != null);
        if (limitReason != null) {
            out.put("limitReason", limitReason);
        }
        return out;
    }

    private CombatForecast.Result project(List<Integer> picks, boolean outcome) {
        var pairs = picks.stream().map(i -> edges.get(i - 1)).toList();
        return CombatForecast.play(game, defender, pairs, game.getPhaseHandler().is(PhaseType.COMBAT_BEGIN), outcome);
    }

    private CombatForecast.Result finish(List<Integer> picks, boolean outcome) {
        var pairs = picks.stream().map(i -> edges.get(i - 1)).toList();
        return CombatForecast.onCopy(game, defender, pairs, game.getPhaseHandler().is(PhaseType.COMBAT_BEGIN), outcome);
    }

    /** Bulk attacks retain the draft and maximize new attackers aimed at one defender. */
    private void largestAttacks(List<Integer> picks, List<Integer> available, Map<Integer, List<Integer>> result) {
        Map<GameEntity, List<Integer>> targets = new LinkedHashMap<>();
        for (int pick : available) {
            targets.computeIfAbsent(edges.get(pick - 1).to(), ignored -> new ArrayList<>()).add(pick);
        }
        for (var entry : targets.entrySet()) {
            var rules = live.getAttackConstraints().getGlobalRestrictions();
            long alreadyThere = picks.stream().filter(n -> edges.get(n - 1).to().equals(entry.getKey())).count();
            int max = Math.min(entry.getValue().size(), Math.min(
                    Objects.requireNonNullElse(rules.getMax(), Integer.MAX_VALUE) - picks.size(),
                    rules.getDefenderMax().getOrDefault(entry.getKey(), Integer.MAX_VALUE) - (int) alreadyThere));
            Combat scratch = new Combat(live, identity);
            addDraft(scratch, picks);
            for (int size = max; size > 0; size--) {
                List<Integer> best = largest(scratch, new ArrayList<>(picks), entry.getValue(), 0, size);
                if (best != null) {
                    for (int option : entry.getValue()) {
                        result.put(option, best);
                    }
                    break;
                }
            }
        }
    }

    private List<Integer> largest(Combat scratch, List<Integer> picks, List<Integer> options, int from, int left) {
        AITimeoutTracker.check();
        if (left == 0) {
            return validate(scratch) == null && (costs(picks).isEmpty() || project(picks, false).declared())
                    ? List.copyOf(picks) : null;
        }
        if (picks.size() >= 128) {
            throw new SearchLimit();
        }
        for (int i = from; i <= options.size() - left; i++) {
            int option = options.get(i);
            Edge edge = edges.get(option - 1);
            if (canAdd(scratch, edge)) {
                add(scratch, edge);
                picks.add(option);
                var result = largest(scratch, picks, options, i + 1, left - 1);
                picks.remove(picks.size() - 1);
                remove(scratch, edge);
                if (result != null) {
                    return result;
                }
            }
        }
        return null;
    }

    private static final class SearchLimit extends RuntimeException {}

    /** A pair is offered only if we can exhibit a complete legal assignment that includes it. */
    private final class Completion {
        private final Set<BitSet> impossible = new HashSet<>();

        boolean with(Combat combat, BitSet chosen, List<Integer> picks, int option) {
            AITimeoutTracker.check();
            if (picks.size() >= 128) {
                throw new SearchLimit();
            }
            Edge edge = edges.get(option);
            add(combat, edge);
            chosen.set(option);
            picks.add(option + 1);
            boolean possible = false;
            if (!impossible.contains(chosen)) {
                if (validate(combat) == null) {
                    possible = costs(picks).isEmpty() || project(picks, false).declared();
                }
                for (int offset = 1; !possible && offset <= edges.size(); offset++) {
                    int i = (option + offset) % edges.size();
                    if (!chosen.get(i) && canAdd(combat, edges.get(i))) {
                        possible = with(combat, chosen, picks, i);
                    }
                }
                if (!possible) {
                    impossible.add((BitSet) chosen.clone());
                }
            }
            picks.remove(picks.size() - 1);
            chosen.clear(option);
            remove(combat, edge);
            return possible;
        }
    }
}
