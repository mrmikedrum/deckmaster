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
import forge.game.phase.PhaseType;

import java.util.ArrayList;
import java.util.BitSet;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** An attack or block editor, backed by Forge's pair restrictions and whole-declaration validators. */
final class CombatDraft implements DraftPreview {
    record Edge(Card card, GameEntity to) {}

    private final Combat live;
    private final Player defender;
    private final List<Edge> edges;
    private final Game game;
    private final IEntityMap identity;
    private final Map<List<Integer>, Map<String, Object>> cache = new LinkedHashMap<>();

    CombatDraft(Combat live, Player defender, List<Edge> edges) {
        this.live = live;
        this.defender = defender;
        this.edges = edges;
        game = live.getAttackingPlayer().getGame();
        identity = new IEntityMap() {
            @Override public Game getGame() { return game; }
            @Override public GameObject map(GameObject object) { return object; }
        };
    }

    private boolean attacking() {
        return defender == null;
    }

    private String shape(List<Integer> picks) {
        return picks.stream().anyMatch(n -> n < 1 || n > edges.size()) || new HashSet<>(picks).size() != picks.size()
                ? "Choose each offered pair at most once." : null;
    }

    private boolean canAdd(Combat combat, Edge edge) {
        return attacking() ? !combat.isAttacking(edge.card()) && CombatUtil.canAttack(edge.card(), edge.to())
                : CombatUtil.canBlock((Card) edge.to(), edge.card(), combat);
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
        if (issue == null) {
            issue = validate(scratch);
        }
        if (issue == null && !costs(picks).isEmpty()) {
            Map<String, Object> previous = cache.get(picks);
            if (previous != null && !Boolean.TRUE.equals(previous.get("committable"))) {
                return (String) previous.get("reason");
            }
            if (previous == null && !project(picks).declared()) {
                return "Forge could not verify payment for this declaration.";
            }
        }
        return issue;
    }

    @Override
    public Map<String, Object> inspect(List<Integer> picks) {
        String issue = shape(picks);
        if (issue != null) {
            throw new IllegalArgumentException(issue);
        }
        Map<String, Object> previous = cache.get(picks);
        if (previous != null) {
            return previous;
        }
        long start = System.nanoTime();
        Combat scratch = new Combat(live, identity);
        issue = addDraft(scratch, picks);
        List<Integer> available = new ArrayList<>();
        List<String> costs = costs(picks);
        boolean limited = false;
        if (issue == null) {
            issue = validate(scratch);
            Completion search = new Completion(start);
            BitSet chosen = new BitSet(edges.size());
            picks.forEach(n -> chosen.set(n - 1));
            for (int i = 0; i < edges.size(); i++) {
                if (!chosen.get(i) && canAdd(scratch, edges.get(i))) {
                    if (search.with(scratch, chosen, new ArrayList<>(picks), i)) {
                        available.add(i + 1);
                    }
                }
            }
            limited = search.limited;
        }

        Map<String, Object> out = new LinkedHashMap<>();
        if (issue == null) {
            CombatForecast.Result result = project(picks);
            if (!result.declared() && !costs.isEmpty()) {
                issue = "Forge could not verify payment for this declaration.";
            } else if (result.outcome() != null) {
                out.put("outcome", result.outcome());
            } else {
                out.put("forecastUnavailable", true);
            }
        }
        out.put("committable", issue == null);
        if (issue != null) {
            out.put("reason", issue);
        }
        out.put("available", available);
        out.put("costs", costs);
        out.put("limited", limited);
        out.put("elapsedMs", (System.nanoTime() - start) / 1_000_000.0);
        if (cache.size() == 32) {
            cache.remove(cache.keySet().iterator().next());
        }
        cache.put(List.copyOf(picks), out);
        return out;
    }

    private CombatForecast.Result project(List<Integer> picks) {
        var pairs = picks.stream().map(i -> edges.get(i - 1)).toList();
        return CombatForecast.play(game, defender, pairs, game.getPhaseHandler().is(PhaseType.COMBAT_BEGIN));
    }

    /** A pair is offered only if we can exhibit a complete legal assignment that includes it. */
    private final class Completion {
        private final long deadline;
        private final Set<BitSet> impossible = new HashSet<>();
        private boolean limited;

        Completion(long start) {
            deadline = start + 90_000_000;
        }

        boolean with(Combat combat, BitSet chosen, List<Integer> picks, int option) {
            if (System.nanoTime() >= deadline || picks.size() >= 128) {
                limited = true;
                return false;
            }
            Edge edge = edges.get(option);
            add(combat, edge);
            chosen.set(option);
            picks.add(option + 1);
            boolean possible = false;
            if (!impossible.contains(chosen)) {
                if (validate(combat) == null) {
                    possible = costs(picks).isEmpty() || project(picks).declared();
                }
                for (int offset = 1; !possible && !limited && offset <= edges.size(); offset++) {
                    int i = (option + offset) % edges.size();
                    if (!chosen.get(i) && canAdd(combat, edges.get(i))) {
                        possible = with(combat, chosen, picks, i);
                    }
                }
                if (!possible && !limited) {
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
