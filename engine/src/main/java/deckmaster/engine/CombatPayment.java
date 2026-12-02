package deckmaster.engine;

import forge.game.Game;
import forge.game.GameEntity;
import forge.game.card.Card;
import forge.game.cost.Cost;
import forge.game.cost.CostPartMana;
import forge.game.cost.CostPayLife;
import forge.game.cost.CostTap;
import forge.game.mana.Mana;
import forge.game.player.Player;
import forge.game.spellability.SpellAbility;
import forge.game.trigger.TriggerType;
import forge.game.zone.ZoneType;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** A read-only proof for common declaration costs. Forge executes the payment on the game thread. */
record CombatPayment(Game game, List<CombatPayment.Tax> taxes, Set<Card> tappingToAttack) {
    record Tax(Card creature, GameEntity target, Cost cost) {}
    record Check(String reason, boolean unverified) {}

    List<String> quotes() {
        return taxes.stream().map(t -> t.creature().getName() + " → " + t.target().getName()
                + " (" + t.cost() + ")").toList();
    }

    Check check() {
        if (taxes.isEmpty()) {
            return new Check(null, false);
        }
        Map<Player, Integer> mana = new LinkedHashMap<>();
        Map<Player, Integer> life = new LinkedHashMap<>();
        for (Tax tax : taxes) {
            Player payer = tax.creature().getController();
            var ability = new SpellAbility.EmptySa(tax.creature(), payer);
            ability.setPayCosts(tax.cost());
            ability.setCardState(tax.creature().getCurrentState());
            ability.setSVar("X", "0");
            for (var part : tax.cost().getCostParts()) {
                if (part instanceof CostPartMana manaPart && manaPart.getManaCostFor(ability).isPureGeneric()) {
                    mana.merge(payer, manaPart.getManaCostFor(ability).getCMC(), Integer::sum);
                } else if (part instanceof CostPayLife && part.convertAmount() != null) {
                    int needed = life.merge(payer, part.convertAmount(), Integer::sum);
                    if (!payer.canPayLife(needed, true, ability)) {
                        return refused("Can't pay the life required to declare");
                    }
                } else {
                    return refused("Forge couldn't verify the payment for this declaration");
                }
            }
        }
        for (var due : mana.entrySet()) {
            if (manaAvailable(due.getKey()) < due.getValue()) {
                return refused("Can't verify enough mana to declare. Float the required mana first");
            }
        }
        return new Check(null, false);
    }

    private Check refused(String why) {
        return new Check(why + " — " + String.join(", ", quotes()) + ".", true);
    }

    private long manaAvailable(Player payer) {
        long floating = 0;
        for (Mana mana : payer.getManaPool()) {
            if (!mana.isRestricted()) {
                floating++;
            }
        }
        // A replacement can change or prevent an otherwise ordinary mana activation.
        if (game.getCardsIn(ZoneType.STATIC_ABILITIES_SOURCE_ZONES).stream()
                .anyMatch(card -> card.getReplacementEffects().stream()
                        .anyMatch(effect -> "ProduceMana".equals(effect.getParam("Event"))))) {
            return floating;
        }
        return floating + payer.getCardsIn(ZoneType.Battlefield).stream()
                .filter(card -> !tappingToAttack.contains(card) && !card.isTapped())
                .filter(card -> card.getTriggers().stream().noneMatch(t ->
                        t.getMode() == TriggerType.Taps || t.getMode() == TriggerType.TapsForMana))
                .filter(card -> card.getManaAbilities().stream().anyMatch(ability -> {
                    var part = ability.getManaPart();
                    var costs = ability.getPayCosts().getCostParts();
                    if (part == null || !part.getOrigProduced().matches("[WUBRGC]")) {
                        return false;
                    }
                    var probe = ability.copy(payer);
                    return part.getManaRestrictions().isEmpty() && part.getExtraManaRestriction().isEmpty()
                            && costs.size() == 1 && costs.get(0) instanceof CostTap
                            && !ability.hasParam("Amount") && ability.getSubAbility() == null
                            && probe.canPlay() && probe.checkRestrictions(payer);
                })).count();
    }
}
