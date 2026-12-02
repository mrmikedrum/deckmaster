package deckmaster.engine;

import forge.game.Game;
import forge.game.GameEntity;
import forge.game.GameObject;
import forge.game.IEntityMap;
import forge.game.ability.AbilityUtils;
import forge.game.card.Card;
import forge.game.combat.AttackConstraints;
import forge.game.combat.Combat;
import forge.game.combat.CombatUtil;
import forge.game.cost.Cost;
import forge.game.player.Player;
import forge.game.staticability.StaticAbilityAttackRestrict;
import forge.game.staticability.StaticAbilityMode;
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
import java.util.function.Predicate;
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
    private final boolean reasked;

    CombatDraft(Combat live, Player defender, List<Edge> edges, Player viewer) {
        this.live = live;
        this.defender = defender;
        this.edges = edges;
        this.viewer = viewer;
        game = live.getAttackingPlayer().getGame();
        reasked = defender == null && game.getPhaseHandler().isRetryingAttackDeclaration();
        identity = new IEntityMap() {
            @Override public Game getGame() { return game; }
            @Override public GameObject map(GameObject object) { return object; }
        };
    }

    @Override
    public Captured capture(List<Integer> picks, List<Integer> attackCandidates, long searchNanos) {
        String issue = shape(picks);
        if (issue != null) {
            throw new IllegalArgumentException(issue);
        }
        if (attackCandidates != null) {
            Map<String, Object> result = inspectAttackSubset(picks, attackCandidates, searchNanos);
            return deadline -> result;
        }
        if (reasked) {
            return inspectReask(picks);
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

    /** Only the dragged candidates may be added. Check the full group before searching smaller combinations. */
    private Map<String, Object> inspectAttackSubset(List<Integer> picks, List<Integer> candidates, long searchNanos) {
        List<Integer> full = new ArrayList<>(picks);
        full.addAll(candidates);
        if (!attacking() || candidates.isEmpty() || shape(full) != null) {
            throw new IllegalArgumentException("Choose distinct attack pairs from this decision.");
        }
        GameEntity target = edges.get(candidates.get(0) - 1).to();
        if (candidates.stream().anyMatch(n -> !target.equals(edges.get(n - 1).to()))) {
            throw new IllegalArgumentException("Choose attack pairs aimed at one defender.");
        }
        Object budget = AITimeoutTracker.arm(System.nanoTime() + searchNanos, true);
        try {
            Combat scratch = new Combat(live, identity);
            AttackCompletion completion = attackCompletion(scratch.getAttackConstraints());
            if (addDraft(scratch, full) == null && completion.from(scratch)) {
                return attackSubset(candidates, null, false);
            }
            List<Integer> best = largestAttack(picks, candidates, target, completion::from);
            List<Integer> kept = best == null ? picks : best;
            List<Integer> additions = kept.subList(picks.size(), kept.size());
            String issue = nextLargerProblem(kept, candidates, completion);
            return attackSubset(additions, (additions.isEmpty() ? "" : "Only " + additions.size() + " of "
                    + candidates.size() + " could attack together. ") + issue, false);
        } catch (AITimeoutTracker.Expired | SearchLimit ignored) {
            return attackSubset(List.of(), "Forge couldn't finish checking that pile. Choose attackers individually.", true);
        } finally {
            AITimeoutTracker.disarm(budget);
        }
    }

    private String nextLargerProblem(List<Integer> kept, List<Integer> candidates, AttackCompletion completion) {
        Map<Card, GameEntity> next = new LinkedHashMap<>(live.getAttackersAndDefenders());
        for (int n : kept) {
            Edge edge = edges.get(n - 1);
            next.put(edge.card(), edge.to());
        }
        Edge extra = candidates.stream().filter(n -> !kept.contains(n)).map(n -> edges.get(n - 1)).findFirst().orElseThrow();
        next.putIfAbsent(extra.card(), extra.to());
        var constraints = completion.constraints();
        var caps = constraints.getGlobalRestrictions();
        if (caps.isLegal(next) && !completion.legal(next)) {
            completion.required().forEach(edge -> next.putIfAbsent(edge.card(), edge.to()));
        }
        // Forge's attack validator returns a boolean. Read the same cap checks, in Forge's order, on the failed draft.
        Integer globalCap = StaticAbilityAttackRestrict.globalAttackRestrict(game);
        boolean globalLimited = globalCap != null && next.size() > globalCap;
        GameEntity target = globalLimited ? null : next.values().stream().distinct()
                .filter(defender -> next.values().stream().filter(defender::equals).count()
                        > caps.getDefenderMax().getOrDefault(defender, Integer.MAX_VALUE)).findFirst().orElse(null);
        if (!globalLimited && target == null) {
            return "This declaration doesn't meet Forge's attack requirements.";
        }
        int cap = target == null ? globalCap : caps.getDefenderMax().get(target);
        String source = game.getCardsIn(ZoneType.STATIC_ABILITIES_SOURCE_ZONES).stream()
                .flatMap(card -> card.getStaticAbilities().stream())
                .filter(ability -> !ability.getHostCard().isFaceDown() && ability.checkConditions(StaticAbilityMode.AttackRestrict)
                        && ability.hasParam("ValidDefender") == (target != null)
                        && (target == null || StaticAbilityAttackRestrict.attackRestrict(ability, target))
                        && AbilityUtils.calculateAmount(ability.getHostCard(), ability.getParamOrDefault("MaxAttackers", "1"), ability) == cap)
                .map(ability -> ability.getHostCard().getName()).findFirst().orElse("Forge");
        String reason = source + " limits " + (target == null ? "this attack" : "attacks on " + target.getName())
                + " to " + cap + (cap == 1 ? " creature." : " creatures.");
        List<String> required = completion.required().stream().map(Edge::card)
                .filter(card -> !card.isFaceDown())
                .filter(card -> constraints.getRequirements().get(card).getSortedRequirements().stream().anyMatch(r -> r.getRight() > 0))
                .map(Card::getName).distinct().sorted().toList();
        return required.isEmpty() ? reason : reason + " " + String.join(", ", required) + " must attack if able.";
    }

    /** Use just the pairings that Forge's own best declaration needs. No alternative targets are searched. */
    private AttackCompletion attackCompletion(AttackConstraints constraints) {
        var legal = constraints.getLegalAttackers();
        Map<Card, GameEntity> witness = new LinkedHashMap<>(legal.getLeft());
        List<Edge> required = new ArrayList<>();
        for (Edge edge : edges) {
            AITimeoutTracker.check();
            if (!edge.to().equals(witness.get(edge.card()))) {
                continue;
            }
            witness.remove(edge.card());
            int without = constraints.countViolations(witness);
            witness.put(edge.card(), edge.to());
            if (without < 0 || without > legal.getRight()) {
                required.add(edge);
            }
        }
        return new AttackCompletion(constraints, legal.getRight(), required);
    }

    private record AttackCompletion(AttackConstraints constraints, int optimum, List<Edge> required) {
        boolean legal(Map<Card, GameEntity> attacks) {
            int violations = constraints.countViolations(attacks);
            return violations >= 0 && violations <= optimum;
        }

        boolean from(Combat combat) {
            return complete(new LinkedHashMap<>(combat.getAttackersAndDefenders()), 0);
        }

        private boolean complete(Map<Card, GameEntity> attacks, int from) {
            AITimeoutTracker.check();
            if (!constraints.getGlobalRestrictions().isLegal(attacks)) {
                return false;
            }
            if (legal(attacks)) {
                return true;
            }
            for (int i = from; i < required.size(); i++) {
                Edge edge = required.get(i);
                if (attacks.putIfAbsent(edge.card(), edge.to()) == null) {
                    boolean complete = complete(attacks, i + 1);
                    attacks.remove(edge.card());
                    if (complete) {
                        return true;
                    }
                }
            }
            return false;
        }
    }

    private static Map<String, Object> attackSubset(List<Integer> additions, String reason, boolean limited) {
        var subset = reason == null ? Map.of("additions", additions) : Map.of("additions", additions, "reason", reason);
        return Map.of("attackSubset", subset, "committable", false, "available", List.of(), "costs", List.of(), "limited", limited);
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

    List<Card> apply(Combat combat, List<Integer> picks) {
        Set<Card> chosen = new java.util.LinkedHashSet<>();
        for (int pick : picks) {
            Edge edge = edges.get(pick - 1);
            if (chosen.add(edge.card()) || !attacking()) {
                add(combat, edge);
            }
        }
        return List.copyOf(chosen);
    }

    boolean reasked() {
        return reasked;
    }

    private Captured inspectReask(List<Integer> picks) {
        Combat scratch = new Combat(live, identity);
        apply(scratch, picks);
        List<String> costs = new ArrayList<>();
        scratch.getAttackersAndDefenders().forEach((card, target) -> {
            Edge edge = new Edge(card, target);
            Cost cost = requiredCost(edge);
            if (cost != null) {
                costs.add(quote(edge, cost));
            }
        });
        String issue = validate(scratch);
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("committable", issue == null && costs.isEmpty());
        result.put("available", List.of());
        // A retry keeps the live attackers and can accept an answer that Forge's controller finishes.
        result.put("unverified", IntStream.rangeClosed(1, edges.size())
                .filter(n -> !picks.contains(n)).boxed().toList());
        result.put("costs", costs);
        result.put("limited", false);
        if (issue != null) {
            result.put("validationUnverified", true);
            result.put("reason", issue + " If you submit this draft, Forge will choose a legal attack.");
        } else if (!costs.isEmpty()) {
            result.put("paymentUnverified", true);
            result.put("reason", "Forge will check payment when you declare.");
        }
        return deadline -> result;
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

    private Cost requiredCost(Edge edge) {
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
        if (issue != null || reasked) {
            return issue;
        }
        Combat scratch = new Combat(live, identity);
        issue = addDraft(scratch, picks);
        return issue == null ? validate(scratch) : issue;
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
            Cost cost = requiredCost(edge);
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
            List<Integer> best = largestAttack(picks, entry.getValue(), entry.getKey(), combat -> validate(combat) == null);
            if (best != null) {
                for (int option : entry.getValue()) {
                    result.put(option, best);
                }
            }
        }
    }

    private List<Integer> largestAttack(List<Integer> picks, List<Integer> candidates, GameEntity target,
                                        Predicate<Combat> accepts) {
        Combat scratch = new Combat(live, identity);
        if (addDraft(scratch, picks) != null) {
            return null;
        }
        var rules = scratch.getAttackConstraints().getGlobalRestrictions();
        int max = Math.min(candidates.size(), Math.min(
                Objects.requireNonNullElse(rules.getMax(), Integer.MAX_VALUE) - scratch.getAttackers().size(),
                rules.getDefenderMax().getOrDefault(target, Integer.MAX_VALUE) - scratch.getAttackersOf(target).size()));
        for (int size = max; size > 0; size--) {
            List<Integer> best = largest(scratch, new ArrayList<>(picks), candidates, 0, size, accepts);
            if (best != null) {
                return best;
            }
        }
        return null;
    }

    private List<Integer> largest(Combat scratch, List<Integer> picks, List<Integer> options, int from, int left,
                                  Predicate<Combat> accepts) {
        AITimeoutTracker.check();
        if (left == 0) {
            return accepts.test(scratch) ? List.copyOf(picks) : null;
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
                var result = largest(scratch, picks, options, i + 1, left - 1, accepts);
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
            boolean complete = complete(combat, chosen, picks, option);
            picks.remove(picks.size() - 1);
            chosen.clear(option);
            remove(combat, edge);
            return complete;
        }

        private boolean complete(Combat combat, BitSet chosen, List<Integer> picks, int option) {
            AITimeoutTracker.check();
            Boolean complete = checked.get(chosen);
            if (complete == null) {
                complete = validate(combat) == null;
                Integer max = attacking() ? combat.getAttackConstraints().getGlobalRestrictions().getMax() : null;
                if (!complete && (max == null || combat.getAttackers().size() < max)) {
                    for (int offset = 1; !complete && offset <= edges.size(); offset++) {
                        int i = (option + offset) % edges.size();
                        if (!chosen.get(i) && canAdd(combat, edges.get(i))) {
                            complete = with(combat, chosen, picks, i);
                        }
                    }
                }
                checked.put((BitSet) chosen.clone(), complete);
            }
            return complete;
        }
    }
}
