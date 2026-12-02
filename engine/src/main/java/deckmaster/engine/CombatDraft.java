package deckmaster.engine;

import forge.game.Game;
import forge.game.GameEntity;
import forge.game.GameObject;
import forge.game.IEntityMap;
import forge.game.card.Card;
import forge.game.combat.Combat;
import forge.game.combat.CombatUtil;
import forge.game.cost.Cost;
import forge.game.player.Player;
import forge.util.AITimeoutTracker;

import java.util.ArrayList;
import java.util.BitSet;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.IntStream;

/** An attack or block editor, backed by Forge's pair restrictions and whole-declaration validators. */
final class CombatDraft implements DraftPreview {
    private static final boolean FORECASTS = Boolean.parseBoolean(System.getenv("DECKMASTER_COMBAT_FORECASTS"));

    record Edge(Card card, GameEntity to) {}
    private record Edit(int add, Integer remove) {}
    private final Combat live;
    private final Player defender;
    private final List<Edge> edges;
    private final Game game;
    private final IEntityMap identity;
    private final Player viewer;

    CombatDraft(Combat live, Player defender, List<Edge> edges, Player viewer) {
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
    public Captured capture(List<Integer> picks, long searchNanos) {
        String issue = shape(picks);
        if (issue != null) {
            throw new IllegalArgumentException(issue);
        }
        Map<String, Object> result;
        try {
            result = inspect(picks, searchNanos);
        } catch (AITimeoutTracker.Expired timeout) {
            return unverified(picks, "Forge couldn't finish checking this declaration.", true);
        }
        if (!FORECASTS || !Boolean.TRUE.equals(result.get("committable"))) {
            return deadline -> result;
        }
        return CombatPosition.capture(game, viewer, defender, picks.stream().map(i -> edges.get(i - 1)).toList(), result);
    }

    private Captured unverified(List<Integer> picks, String reason, boolean limited) {
        Set<Integer> selected = Set.copyOf(picks);
        var available = IntStream.rangeClosed(1, edges.size()).filter(n -> !selected.contains(n)).boxed().toList();
        return deadline -> Map.of("committable", false, "validationUnverified", true, "forecastUnavailable", true,
                "reason", reason, "available", List.of(), "unverified", available, "costs", List.of(), "limited", limited);
    }

    private boolean attacking() {
        return defender == null;
    }

    private String shape(List<Integer> picks) {
        return picks.stream().anyMatch(n -> n < 1 || n > edges.size()) || new HashSet<>(picks).size() != picks.size()
                ? "Choose each offered pair at most once." : null;
    }

    private boolean canAdd(Combat combat, Edge edge) {
        if (!edge.card().isInPlay() || (edge.to() instanceof Card target && !target.isInPlay())) {
            return false;
        }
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

    private Cost unpaidCost(Edge edge) {
        if (live.hasPaidDeclarationCost(edge.card(), edge.to())) {
            return null;
        }
        Cost cost = attacking() ? CombatUtil.getAttackCost(game, edge.card(), edge.to())
                : CombatUtil.getBlockCost(game, edge.card(), (Card) edge.to());
        return cost == null || cost.isFree() ? null : cost;
    }

    private String quote(Edge edge, Cost cost) {
        return edge.card().getName() + " → " + edge.to().getName() + " (" + cost + ")";
    }

    @Override
    public String problem(List<Integer> picks) {
        String issue = shape(picks);
        if (issue != null) {
            return issue;
        }
        Combat scratch = new Combat(live, identity);
        issue = addDraft(scratch, picks);
        return issue == null ? validate(scratch) : issue;
    }

    @Override
    public String pay(List<Integer> picks) {
        List<Edge> draft = picks.stream().map(i -> edges.get(i - 1)).toList();
        if (draft.stream().noneMatch(edge -> unpaidCost(edge) != null)) {
            return null;
        }
        List<Card> tapped = new ArrayList<>();
        apply(live, picks);
        try {
            if (attacking()) {
                // As in Forge's declaration, attackers without vigilance cannot tap for payment.
                for (Card attacker : live.getAttackers()) {
                    if (!attacker.isTapped() && !attacker.attackVigilance()) {
                        attacker.setTapped(true);
                        tapped.add(attacker);
                    }
                }
            }
            for (Edge edge : draft) {
                Cost cost = unpaidCost(edge);
                if (cost == null) {
                    continue;
                }
                boolean paid = attacking() ? CombatUtil.checkPropagandaEffects(game, edge.card(), live, List.of())
                        : CombatUtil.payRequiredBlockCosts(game, edge.card(), (Card) edge.to());
                if (!paid) {
                    return "Forge couldn't pay " + quote(edge, cost) + ".";
                }
                live.markDeclarationCostPaid(edge.card(), edge.to());
            }
        } finally {
            tapped.forEach(card -> card.setTapped(false));
            draft.forEach(edge -> remove(live, edge));
        }
        return problem(picks);
    }

    private Map<String, Object> inspect(List<Integer> picks, long searchNanos) {
        Combat scratch = new Combat(live, identity);
        String issue = addDraft(scratch, picks);
        List<Integer> available = new ArrayList<>();
        List<Integer> unverified = new ArrayList<>();
        Map<Integer, List<Integer>> allAttack = new LinkedHashMap<>();
        List<String> costs = new ArrayList<>();
        for (int pick : picks) {
            AITimeoutTracker.check();
            Edge edge = edges.get(pick - 1);
            Cost cost = unpaidCost(edge);
            if (cost != null) {
                costs.add(quote(edge, cost));
            }
        }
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
        if (issue == null && !costs.isEmpty()) {
            issue = "Forge will check payment when you declare.";
            out.put("paymentUnverified", true);
        }
        out.put("committable", issue == null);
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
            return validate(scratch) == null ? List.copyOf(picks) : null;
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
        private final Map<BitSet, Boolean> checked = new java.util.HashMap<>();

        boolean with(Combat combat, BitSet chosen, List<Integer> picks, int option) {
            AITimeoutTracker.check();
            if (picks.size() >= 128) {
                throw new SearchLimit();
            }
            Edge edge = edges.get(option);
            add(combat, edge);
            chosen.set(option);
            picks.add(option + 1);
            Boolean complete = checked.get(chosen);
            if (complete == null) {
                complete = validate(combat) == null;
                for (int offset = 1; !complete && offset <= edges.size(); offset++) {
                    int i = (option + offset) % edges.size();
                    if (!chosen.get(i) && canAdd(combat, edges.get(i))) {
                        complete = with(combat, chosen, picks, i);
                    }
                }
                checked.put((BitSet) chosen.clone(), complete);
            }
            picks.remove(picks.size() - 1);
            chosen.clear(option);
            remove(combat, edge);
            return complete;
        }
    }
}
