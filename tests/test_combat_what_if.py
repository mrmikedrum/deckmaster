"""Combat draft validation and forecasts through a real Forge table."""
import json
import os
import socket
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from unittest.mock import patch

from deckmaster import engine
from tests.protocol_capture import table_engine as isolated_engine

SEATS = ("You", "Opponent")


@contextmanager
def table_engine(*, table=True, forecasts=True):
    with patch.dict(os.environ):
        if forecasts:
            os.environ["DECKMASTER_COMBAT_FORECASTS"] = "true"
        else:
            os.environ.pop("DECKMASTER_COMBAT_FORECASTS", None)
        with isolated_engine(table=table):
            yield


class CombatTable:
    def __init__(self, port, names):
        seats = [dict(name=name, commanders=["Marath, Will of the Wild"], main=[[99, "Forest"]],
                      watch=True, seed=119 + i) for i, name in enumerate(names)]
        self.sessions = engine.request(dict(cmd="table", people=0, port=port, seats=seats))["seats"]
        self.pool = ThreadPoolExecutor(max_workers=len(names) * 2)
        self.answers = []
        self.last = {}
        self.revision = 0

    def run(self, who, cmd, **args):
        return engine.request(dict(cmd=cmd, session=self.sessions[who], **args))

    def stop(self):
        engine.request({"cmd": "table_end"})
        self.pool.shutdown()
        for answer in self.answers:
            answer.result()

    def decision(self):
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            for who in self.sessions:
                try:
                    reply = self.run(who, "view")
                except engine.EngineError as error:
                    # Polls can meet a seat before Forge starts or while its live view is changing.
                    if "PhaseHandler.getTurn()" not in str(error) and str(error) not in (
                            "java.util.ConcurrentModificationException", "java.lang.NullPointerException"):
                        raise
                    continue
                decision = reply.get("decision")
                if decision and decision["id"] != self.last.get(who):
                    return who, decision, reply["view"]
            time.sleep(0.01)
        raise AssertionError("no new decision at the table")

    def answer(self, who, decision, answer):
        self.last[who] = decision["id"]
        self.answers.append(self.pool.submit(self.run, who, "answer", id=decision["id"], answer=answer))

    def advance(self, condition, otherwise=None):
        for _ in range(80):
            who, d, view = self.decision()
            if condition(who, d, view):
                return who, d, view
            picks = otherwise(who, d, view) if otherwise else None
            self.answer(who, d, picks if picks is not None else self.default(d))
        raise AssertionError("the table did not reach the intended combat decision")

    @staticmethod
    def default(d):
        return [1] if d["kind"] == "play" else list(range(1, d["min"] + 1))

    def play_named(self, seat, words, when=lambda view: True, choose=()):
        def select(_, decision, _view):
            if decision["kind"] in ("choose", "targets", "mode"):
                for word in choose:
                    for index, option in enumerate(decision["options"], 1):
                        if word.lower() in option.lower():
                            return [index]
            return None

        who, decision, _ = self.advance(lambda who, d, view: who == seat and d["kind"] == "play"
                                        and when(view) and any(words.lower() in o.lower() for o in d["options"]), select)
        self.answer(who, decision, [next(i for i, o in enumerate(decision["options"], 1)
                                         if words.lower() in o.lower())])
        self.advance(lambda _, d, view: d["kind"] == "play" and not view["stack"], select)

    def draft(self, who, decision, picks, **kwargs):
        self.revision += 1
        result = self.run(who, "what_if", id=decision["id"], revision=self.revision, answer=picks, **kwargs)
        assert result["revision"] == self.revision and result["id"] == decision["id"]
        return result

    def setup(self, armies):
        who, _, _ = self.advance(lambda who, d, view: who == "You" and d["kind"] == "play"
                                  and view["phase"] == "MAIN1")
        for seat, cards in armies.items():
            for name in cards:
                self.run(who, "override", args=["create", name, "battlefield", seat])
        return who

    @staticmethod
    def cards(view):
        return {(p["name"], c["name"]): c["id"] for p in view["players"] for c in p["battlefield"]}

    def attack(self, attackers=()):
        who, d, view = self.advance(lambda who, d, _: who == "You" and d["kind"] == "attack")
        cards = self.cards(view)
        picks = [d["refs"].index(dict(card=cards[("You", c)], to="Opponent")) + 1 for c in attackers]
        return who, d, view, picks

    def blocks(self, attackers):
        who, d, _, picks = self.attack(attackers)
        self.answer(who, d, picks)
        return self.advance(lambda who, d, _: who == "Opponent" and d["kind"] == "block")

    @staticmethod
    def block_pairs(decision, view, *pairs):
        cards = CombatTable.cards(view)
        return [decision["refs"].index(dict(card=cards[("Opponent", b)], blocks=cards[("You", a)])) + 1 for b, a in pairs]


@contextmanager
def scenario(names=SEATS):
    engine.request({"cmd": "sessions"})
    for attempt in range(3):
        with socket.socket() as port:
            port.bind(("127.0.0.1", 0))
            available = port.getsockname()[1]
        try:
            table = CombatTable(available, names)
        except engine.EngineError as error:
            if "Address already in use" not in str(error) or attempt == 2:
                raise
        else:
            break
    try:
        yield table
    finally:
        table.stop()


def player(outcome, name):
    return next(p for p in outcome["players"] if p["player"] == name)


def native_tax_trace(preview=False):
    """Capture this declaration on either main or the draft editor, including its full replay."""
    with table_engine(table=False, forecasts=False):
        start = engine.request(dict(cmd="start", commanders=["Marath, Will of the Wild"],
                                    main=[[50, "Forest"], [49, "Island"]], opponents=1, seed=121, turns=4))

        def run(cmd, **kwargs):
            return engine.request(dict(cmd=cmd, session=start["session"], **kwargs))

        run("answer", answer=[1])
        before = run("view")["view"]
        opponent = next(p["name"] for p in before["players"] if p["name"] != before["me"])
        for card in ("Fencing Ace", "Grizzly Bears", "Plains", "Plains"):
            run("override", args=["create", card])
        run("override", args=["create", "Ghostly Prison", "battlefield", opponent])
        declared = False
        for _ in range(30):
            d = run("decision")["decision"]
            if d["kind"] == "attack":
                picks = [next(i for i, label in enumerate(d["options"], 1) if label.startswith(name))
                         for name in ("Fencing Ace", "Grizzly Bears")]
                if preview:
                    what_if = run("what_if", id=d["id"], revision=1, answer=picks)
                    if not what_if["paymentUnverified"] or len(what_if["costs"]) != 2:
                        raise AssertionError(what_if)
                run("answer", id=d["id"], answer=picks)
                declared = True
            elif declared and d["kind"] == "play":
                break
            else:
                run("answer", answer=CombatTable.default(d))
        else:
            raise AssertionError("the game did not return to priority after the taxed attack")
        view = run("view")["view"]
        fork = run("fork", via="replay")
        try:
            replay_view = engine.request(dict(cmd="view", session=fork["session"]))["view"]
            replay = dict(replayed=fork["replayed"], options=fork["decision"]["options"], ids=fork.get("ids"))
        finally:
            fork_end = engine.request(dict(cmd="end", session=fork["session"]))
        live_end = run("end")

        def record(path):
            rows = [json.loads(line) for line in Path(path).read_text().splitlines()]
            for row in rows:
                if row.get("t") == "start":
                    row.pop("forge", None)  # The patch series has its own build id.
            return rows

        def position(v):
            return dict(phase=v["phase"], players=[dict(name=p["name"], life=p["life"],
                        tapped=[c["name"] for c in p["battlefield"] if c.get("tapped")]) for p in v["players"]])

        return dict(live=position(view), replay=replay, replay_position=position(replay_view),
                    record=record(live_end["records"]), replay_record=record(fork_end["records"]))


def native_reask_trace(initial, addition, preview=False):
    """Run a paid-attack retry against either main or this branch."""
    with table_engine(table=False, forecasts=False):
        start = engine.request(dict(cmd="start", commanders=["Marath, Will of the Wild"],
                                    main=[[50, "Forest"], [49, "Island"]], opponents=1, seed=121, turns=4))

        def run(cmd, **kwargs):
            return engine.request(dict(cmd=cmd, session=start["session"], **kwargs))

        run("answer", answer=[1])
        for card in dict.fromkeys(initial + addition):
            run("override", args=["create", card])
        declared = False
        retry = None
        try:
            for _ in range(30):
                d = run("decision")["decision"]
                view = run("view")["view"]
                if d["kind"] == "attack":
                    self_cards = next(p["battlefield"] for p in view["players"] if p["name"] == view["me"])
                    names = {c["id"]: c["name"] for c in self_cards}
                    picks = [next(i for i, ref in enumerate(d["refs"], 1) if names[ref["card"]] == name)
                             for name in (addition if declared else initial)]
                    if declared:
                        if retry is not None:
                            raise AssertionError("the retry did not resolve the combat")
                        retry = dict(shown=sorted(names[a["id"]] for a in view["combat"]["attackers"]),
                                     accepted=[d["options"][i - 1] for i in picks], offered=d["options"])
                        if preview:
                            report = run("what_if", id=d["id"], revision=1, answer=picks)
                            if addition and not report["committable"]:
                                raise AssertionError(report)
                            if not addition and (not report["validationUnverified"] or "Forge will choose" not in report["reason"]):
                                raise AssertionError(report)
                    run("answer", id=d["id"], answer=picks)
                    declared = True
                elif retry is not None and d["kind"] == "play" and view["phase"] == "MAIN2":
                    return dict(retry=retry, phase=view["phase"], life={p["name"]: p["life"] for p in view["players"]},
                                tapped=[c["name"] for c in view["players"][0]["battlefield"] if c.get("tapped")])
                else:
                    run("answer", answer=CombatTable.default(d))
            raise AssertionError("the game did not return to priority after redeclaring")
        finally:
            run("end")


def native_empty_reask_trace(preview=False):
    with table_engine(forecasts=False), scenario(SEATS + ("Dack",)) as table:
        table.setup({"You": ["Juggernaut"], "Opponent": ["Ghostly Prison"]})
        who, d, _, picks = table.attack(["Juggernaut"])
        table.answer(who, d, picks)
        who, retry, view, _ = table.attack()
        if preview:
            report = table.draft(who, retry, [])
            if not report["validationUnverified"] or "Forge will choose" not in report["reason"]:
                raise AssertionError(report)
        shown = view["combat"]["attackers"]
        table.answer(who, retry, [])
        _, _, after = table.advance(lambda _, d, v: d["kind"] == "play" and v["phase"] == "MAIN2")
        return dict(retry=dict(shown=shown, accepted=[], offered=retry["options"]), phase=after["phase"],
                    life={p["name"]: p["life"] for p in after["players"]})


TAX_REASKS = {
    "pass": (["Mogg Flunkies", "Qal Sisma Behemoth"], []),
    "supplement": (["Orcish Conscripts", "Juggernaut", "Qal Sisma Behemoth"], ["Grizzly Bears"]),
}


@unittest.skipUnless(engine.FORGE_BUILD.exists(), "requires installed Forge")
class CombatWhatIfTest(unittest.TestCase):
    def test_palace_guard_blocks_two_and_masako_allows_tapped_blocker(self):
        with table_engine(), scenario() as table:
            table.setup({"You": ["Savannah Lions", "Elite Vanguard"],
                               "Opponent": ["Palace Guard", "Masako the Humorless"]})
            # Tap after the defender's untap step so the declaration sees a tapped Palace Guard.
            table.advance(lambda who, d, view: who == "You" and view["turn"] >= 3
                                    and d["kind"] == "play" and view["phase"] == "MAIN1")
            table.run("You", "override", args=["tap", "Palace Guard"])
            who, d, view = table.blocks(["Savannah Lions", "Elite Vanguard"])
            first, second = table.block_pairs(d, view, ("Palace Guard", "Savannah Lions"), ("Palace Guard", "Elite Vanguard"))
            self.assertIn(second, table.draft(who, d, [first])["available"])
            preview = table.draft(who, d, [first, second])
            self.assertTrue(preview["committable"], preview)
            out = preview["outcome"]
            self.assertEqual(player(out, "Opponent")["damage"], 0)
            deaths = {c["card"] for c in out["creatures"] if c["died"]}
            self.assertEqual(len(deaths), 2)
            self.assertIn(table.cards(view)[("Opponent", "Palace Guard")], deaths)
            table.answer(who, d, [first, second])
            _, _, later = table.advance(lambda who, d, view: view["phase"] == "MAIN2" and view["active"] == "You")
            combatants = {c["id"] for p in later["players"] for c in p.get("graveyard", [])}
            self.assertTrue(deaths <= combatants)

    def test_menace_is_incomplete_and_refusal_preserves_decision_and_record(self):
        with table_engine(), scenario() as table:
            table.setup({"You": ["Boggart Brute"], "Opponent": ["Silvercoat Lion", "Elite Vanguard"]})
            who, d, view = table.blocks(["Boggart Brute"])
            first, second = table.block_pairs(d, view, ("Silvercoat Lion", "Boggart Brute"), ("Elite Vanguard", "Boggart Brute"))
            path = Path(table.run(who, "decision")["records"])
            baseline = path.read_bytes()
            empty = table.draft(who, d, [])
            self.assertEqual(set(empty["available"]), {first, second})
            half = table.draft(who, d, [first])
            self.assertFalse(half["committable"])
            self.assertIn("one more blocker", half["reason"])
            self.assertEqual(half["available"], [second])
            with self.assertRaisesRegex(engine.EngineError, "one more blocker"):
                table.run(who, "answer", id=d["id"], answer=[first])
            self.assertEqual(table.run(who, "view")["decision"]["id"], d["id"])
            self.assertEqual(path.read_bytes(), baseline)
            self.assertTrue(table.draft(who, d, [first, second])["committable"])

    def test_lure_requirement_comes_from_forge(self):
        with table_engine(), scenario() as table:
            table.setup({"You": ["Taunting Elf"], "Opponent": ["Silvercoat Lion", "Elite Vanguard"]})
            who, d, _ = table.blocks(["Taunting Elf"])
            empty = table.draft(who, d, [])
            self.assertFalse(empty["committable"])
            self.assertIn("must block", empty["reason"])
            self.assertEqual(empty["available"], [1, 2])
            self.assertTrue(table.draft(who, d, [1, 2])["committable"])

    def test_private_hand_cannot_change_forecast_availability_or_values(self):
        results = []
        for card in ("Forest", "Siege-Gang Commander"):
            with table_engine(), scenario() as table:
                who = table.setup({"You": ["Goblin Lackey"], "Opponent": ["Silvercoat Lion"]})
                table.run(who, "override", args=["create", card, "hand", "You"])
                who, decision, _ = table.blocks(["Goblin Lackey"])
                result = table.draft(who, decision, [])
                self.assertTrue(result["committable"])
                self.assertTrue(result["forecastUnavailable"])
                results.append({key: value for key, value in result.items()
                                if key not in ("id", "revision")})
        self.assertEqual(*results)

    def test_search_limits_keep_all_required_blockers_reachable(self):
        with table_engine(), scenario() as table:
            who = table.setup({"You": ["Taunting Elf"], "Opponent": ["Plains"] * 10})
            table.run(who, "override", args=["life", "129", "Opponent"])
            table.run(who, "override", args=["create", "Storm Herd", "hand", "Opponent"])
            who, decision, _ = table.advance(lambda who, d, _: who == "Opponent" and d["kind"] == "play"
                                             and "Storm Herd" in d["options"])
            table.answer(who, decision, [decision["options"].index("Storm Herd") + 1])
            who, decision, _ = table.blocks(["Taunting Elf"])
            all_pairs = list(range(1, 130))
            self.assertEqual(len(decision["options"]), len(all_pairs))
            timeout = table.draft(who, decision, [], searchMs=0)
            self.assertEqual(timeout["limitReason"], "time")
            self.assertFalse(timeout["committable"])
            self.assertEqual(timeout["unverified"], all_pairs)
            near_end = all_pairs[:-1]
            depth = table.draft(who, decision, near_end)
            self.assertEqual(depth["limitReason"], "depth")
            self.assertEqual(depth["unverified"], all_pairs[-1:])
            retry = table.draft(who, decision, near_end, searchMs=0)
            self.assertEqual(retry["limitReason"], "time", "limited results must not be cached")
            self.assertTrue(table.draft(who, decision, all_pairs)["committable"])
            table.answer(who, decision, all_pairs)
            table.advance(lambda _, d, view: d["kind"] == "play" and view["phase"] == "MAIN2")

    def test_attack_cap_limits_available_and_bulk_attack(self):
        with table_engine(), scenario(SEATS + ("Dack",)) as table:
            table.setup({"You": ["Fencing Ace", "Elite Vanguard"], "Opponent": ["Silent Arbiter"]})
            who, decision, _, picks = table.attack(["Fencing Ace", "Elite Vanguard"])
            empty = table.draft(who, decision, [])
            refs = decision["refs"]
            self.assertEqual(empty["available"], list(range(1, len(refs) + 1)))
            self.assertEqual(empty["allAttack"], {
                str(n): [next(i for i, r in enumerate(refs, 1) if r["to"] == ref["to"])]
                for n, ref in enumerate(refs, 1)
            })
            one = table.draft(who, decision, [picks[0]])
            self.assertTrue(one["committable"])
            replacement = refs.index(dict(card=refs[picks[0] - 1]["card"], to="Dack")) + 1
            self.assertEqual(one["available"], [replacement])
            self.assertEqual(one["unverified"], [])
            out = table.draft(who, decision, [replacement])["outcome"]
            self.assertEqual(player(out, "Opponent")["damage"], 0)
            self.assertEqual(player(out, "Dack")["damage"], 2)

    def test_dragged_attack_subset_excludes_other_attackers_and_uses_forge_limits(self):
        with table_engine(forecasts=False):
            for restricted in (False, True):
                with self.subTest(restricted=restricted), scenario() as table:
                    table.setup({"You": ["Grizzly Bears"] * 12 + ["Savannah Lions"],
                                 "Opponent": ["Silent Arbiter", "Crawlspace"] if restricted else []})
                    who, decision, view, (lion,) = table.attack(["Savannah Lions"])
                    bears = {c["id"] for c in view["players"][0]["battlefield"] if c["name"] == "Grizzly Bears"}
                    candidates = [i for i, ref in enumerate(decision["refs"], 1) if ref["card"] in bears]
                    self.assertEqual(len(candidates), 12)
                    initial = table.draft(who, decision, [])
                    self.assertIn(lion, initial["available"])
                    subset = table.draft(who, decision, [], attackCandidates=candidates)["attackSubset"]
                    if restricted:
                        self.assertEqual(len(subset["additions"]), 1)
                        self.assertIn(subset["additions"][0], candidates)
                        self.assertIn("Only 1 of 12", subset["reason"])
                        self.assertIn("Silent Arbiter limits this attack to 1 creature", subset["reason"])
                        self.assertNotIn("Crawlspace", subset["reason"])
                    else:
                        self.assertEqual(subset, {"additions": candidates})
                    self.assertEqual(table.draft(who, decision, []), dict(initial, revision=table.revision))
                    table.answer(who, decision, subset["additions"])
                    _, _, after = table.advance(lambda _, d, v: d["kind"] == "play" and v["phase"] == "MAIN2")
                    self.assertEqual(next(p["life"] for p in after["players"] if p["name"] == "Opponent"),
                                     40 - 2 * len(subset["additions"]))

    def test_dragged_attack_subset_can_be_completed_by_a_mandatory_attacker(self):
        with table_engine(forecasts=False):
            for restricted in (True, False):
                with self.subTest(restricted=restricted), scenario() as table:
                    who = table.setup({"You": ["Grizzly Bears"] * 12 + ["Juggernaut", "Forest"],
                                       "Opponent": ["Crawlspace"] if restricted else []})
                    table.run(who, "override", args=["create", "Giant Growth", "hand"])
                    for merged in (True, False):
                        with self.subTest(merged=merged):
                            who, decision, view = table.advance(lambda w, d, v: w == "You" and v["turn"] >= 3
                                and (d.get("ahead", {}).get("kind") == "attack" if merged else d["kind"] == "attack"))
                            refs = decision["ahead"]["refs"] if merged else decision["refs"]
                            battlefield = view["players"][0]["battlefield"]
                            bears = {c["id"] for c in battlefield if c["name"] == "Grizzly Bears"}
                            juggernaut = next(c["id"] for c in battlefield if c["name"] == "Juggernaut")
                            options = [i for i, r in enumerate(refs, 1) if r["card"] in bears]
                            required = next(i for i, r in enumerate(refs, 1) if r["card"] == juggernaut)
                            self.assertEqual(len(options), 12)
                            first = table.draft(who, decision, [], attackCandidates=options)
                            second = table.draft(who, decision, [required], attackCandidates=options)
                            self.assertFalse(first["limited"])
                            self.assertFalse(second["limited"])
                            self.assertEqual(first["attackSubset"], second["attackSubset"])
                            subset = first["attackSubset"]
                            self.assertEqual(subset["additions"], options[:1] if restricted else options)
                            if restricted:
                                self.assertIn("Crawlspace limits", subset["reason"])
                                self.assertIn("2", subset["reason"])
                                self.assertIn("Juggernaut must attack", subset["reason"])
                            incomplete = table.draft(who, decision, subset["additions"])
                            self.assertFalse(incomplete["committable"])
                            completed = [*subset["additions"], required]
                            self.assertTrue(table.draft(who, decision, completed)["committable"])
                            if merged:
                                table.answer(who, decision, [1])
                            else:
                                table.answer(who, decision, completed)
                    _, _, after = table.advance(lambda _, d, v: d["kind"] == "play" and v["phase"] == "MAIN2"
                                                and v["active"] == "You")
                    self.assertEqual(next(p["life"] for p in after["players"] if p["name"] == "Opponent"),
                                     40 - 5 - (2 if restricted else 24))

    def test_dragged_attack_subset_reserves_the_goaded_attackers_only_defender(self):
        with table_engine(forecasts=False), scenario(SEATS + ("Dack",)) as table:
            who = table.setup({"You": ["Grizzly Bears"] * 12 + ["Hill Giant", "Forest"],
                               "Opponent": ["Crawlspace"], "Dack": ["Island"] * 3})
            table.run(who, "override", args=["create", "Giant Growth", "hand"])
            table.run(who, "override", args=["create", "Psychic Impetus", "hand", "Dack"])
            table.play_named("Dack", "Psychic Impetus", choose=("Hill Giant",))
            for merged in (True, False):
                with self.subTest(merged=merged):
                    who, decision, view = table.advance(lambda w, d, v: w == "You"
                        and (d.get("ahead", {}).get("kind") == "attack" if merged else d["kind"] == "attack"))
                    refs = decision["ahead"]["refs"] if merged else decision["refs"]
                    battlefield = view["players"][0]["battlefield"]
                    giant = next(c["id"] for c in battlefield if c["name"] == "Hill Giant")
                    bears = {c["id"] for c in battlefield if c["name"] == "Grizzly Bears"}
                    self.assertEqual([ref["to"] for ref in refs if ref["card"] == giant], ["Opponent"])
                    required = next(i for i, ref in enumerate(refs, 1) if ref["card"] == giant)
                    options = [i for i, ref in enumerate(refs, 1) if ref["card"] in bears and ref["to"] == "Opponent"]
                    self.assertEqual(len(options), 12)
                    first = table.draft(who, decision, [], attackCandidates=options, searchMs=45)
                    second = table.draft(who, decision, [required], attackCandidates=options, searchMs=45)
                    self.assertFalse(first["limited"], first)
                    self.assertFalse(second["limited"], second)
                    self.assertEqual(first["attackSubset"], second["attackSubset"])
                    self.assertEqual(first["attackSubset"]["additions"], options[:1])
                    self.assertIn("Crawlspace", first["attackSubset"]["reason"])
                    self.assertTrue(table.draft(who, decision, [required, options[0]])["committable"])
                    if merged:
                        table.answer(who, decision, [1])

    def test_revealed_library_top_preserves_the_live_attack(self):
        with table_engine(), scenario() as table:
            table.setup({"You": ["Vampire Nocturnus"], "Opponent": ["Wind Drake"]})
            who, _, _ = table.advance(lambda who, d, view: who == "You" and view["turn"] >= 3
                                      and d["kind"] == "play" and view["phase"] == "MAIN1")
            table.run(who, "override", args=["create", "Doom Blade", "library"])
            who, d, view, picks = table.attack(["Vampire Nocturnus"])
            nocturnus = next(c for c in view["players"][0]["battlefield"] if c["name"] == "Vampire Nocturnus")
            self.assertEqual((nocturnus["power"], nocturnus["toughness"]), (5, 4))
            self.assertIn("Flying", nocturnus["keywords"])
            out = table.draft(who, d, picks)["outcome"]
            self.assertEqual(player(out, "Opponent")["damage"], 5)
            table.answer(who, d, picks)
            who, blocks, _ = table.advance(lambda who, d, _: who == "Opponent" and d["kind"] == "block")
            out = table.draft(who, blocks, [])["outcome"]
            self.assertEqual(player(out, "Opponent")["damage"], 5)
            table.answer(who, blocks, [])
            _, _, after = table.advance(lambda _, d, view: d["kind"] == "play" and view["phase"] == "MAIN2")
            opponent = next(p for p in after["players"] if p["name"] == "Opponent")
            self.assertEqual(opponent["life"], 35)

    def test_public_copy_divergence_leaves_the_legal_live_block_available(self):
        with table_engine(), scenario() as table:
            who = table.setup({"You": ["Outland Boar", "Skullbriar, the Walking Grave"],
                               "Opponent": ["Coram, the Undertaker"]})
            table.run(who, "override", args=["counter", "Skullbriar, the Walking Grave", "+1/+1", "+3"])
            table.run(who, "override", args=["move", "Skullbriar, the Walking Grave", "graveyard"])
            who, d, view = table.blocks(["Outland Boar"])
            picks = table.block_pairs(d, view, ("Coram, the Undertaker", "Outland Boar"))
            self.assertEqual(table.draft(who, d, [])["available"], picks)
            result = table.draft(who, d, picks)
            self.assertTrue(result["committable"])
            self.assertTrue(result["forecastUnavailable"])
            self.assertNotIn("outcome", result)
            table.answer(who, d, picks)
            _, _, after = table.advance(lambda _, d, view: d["kind"] == "play" and view["phase"] == "MAIN2")
            active = next(p for p in after["players"] if p["name"] == "You")
            self.assertIn("Outland Boar", [c["name"] for c in active["graveyard"]])
            defender = next(p for p in after["players"] if p["name"] == "Opponent")
            self.assertEqual(defender["life"], 40)

    def test_completed_dungeon_stops_forecast_at_barrowins_attack_trigger(self):
        barrowin = "Barrowin of Clan Undurr"
        with patch.dict(os.environ, DECKMASTER_TEST_DIAGNOSTICS="true"), table_engine(), scenario() as table:
            table.setup({"You": ["Plains"] * 7})
            who, _, _ = table.advance(lambda who, d, view: who == "You" and d["kind"] == "play"
                                      and view["phase"] == "MAIN1")

            def choose(_, d, _view):
                if d["kind"] in ("choose", "targets"):
                    for i, option in enumerate(d["options"], 1):
                        if "Benalish Marshal" in option:
                            return [i]
                return None

            # Forge chooses a dungeon. Venture until it completes, even if it picks the seven-room dungeon.
            for _ in range(7):
                table.run(who, "override", args=["create", "Radiant Solar", "hand"])
                _, d, _ = table.advance(lambda who, d, _: who == "You" and d["kind"] == "play"
                                        and any("Venture into the dungeon" in o for o in d["options"]), choose)
                table.answer(who, d, [next(i for i, o in enumerate(d["options"], 1) if "Venture into the dungeon" in o)])
                _, d, main = table.advance(lambda who, d, view: who == "You" and d["kind"] == "play"
                                           and view["phase"] == "MAIN1" and not view["stack"], choose)
                if table.run(who, "test_preview_state", id=d["id"])["dungeons"]:
                    break
            else:
                self.fail("Forge did not complete a dungeon within seven ventures")

            table.run(who, "override", args=["create", barrowin])
            table.run(who, "override", args=["counter", barrowin, "+1/+1", "+8"])
            table.run(who, "override", args=["create", "Benalish Marshal", "graveyard"])
            table.advance(lambda who, d, view: who == "You" and d["kind"] == "play"
                          and view["phase"] == "MAIN1" and view["turn"] > main["turn"], choose)
            who, d, view, picks = table.attack([barrowin])
            before = next(p for p in view["players"] if p["name"] == "Opponent")["life"]
            power = next(c for p in view["players"] if p["name"] == "You"
                         for c in p["battlefield"] if c["name"] == barrowin)["power"]
            result = table.draft(who, d, picks)
            self.assertTrue(result["committable"])
            self.assertTrue(result["forecastUnavailable"])
            self.assertNotIn("outcome", result)
            table.answer(who, d, picks)
            _, _, stack = table.advance(lambda _, d, view: d["kind"] == "play" and any(
                "return up to one creature" in s["text"].lower() for s in view["stack"]), choose)
            self.assertEqual(stack["phase"], "COMBAT_DECLARE_ATTACKERS")
            _, _, after = table.advance(lambda _, d, view: d["kind"] == "play" and view["phase"] == "MAIN2", choose)
            opponent = next(p for p in after["players"] if p["name"] == "Opponent")
            self.assertEqual(opponent["life"], before - power - 1)  # Benalish Marshal buffs Barrowin.

    def test_live_power_is_descriptive_and_forecasts_are_off_by_default(self):
        with table_engine(forecasts=False), scenario() as table:
            table.setup({"You": ["Treefolk Harbinger", "Doran, the Siege Tower"]})
            who, d, view, picks = table.attack(["Treefolk Harbinger"])
            you = next(p for p in view["players"] if p["name"] == "You")
            harbinger = next(c for c in you["battlefield"] if c["name"] == "Treefolk Harbinger")
            self.assertEqual((harbinger["power"], harbinger["combatPower"]), (0, 3))
            reply = table.draft(who, d, picks)
            self.assertTrue(reply["committable"])
            self.assertNotIn("outcome", reply)

    def test_nils_only_taxes_attackers_with_counters(self):
        with table_engine(forecasts=False), scenario() as table:
            who = table.setup({"You": ["Fencing Ace", "Grizzly Bears"], "Opponent": ["Nils, Discipline Enforcer"]})
            table.run(who, "override", args=["counter", "Grizzly Bears", "+1/+1", "+1"])
            who, d, view, (ace, bear) = table.attack(["Fencing Ace", "Grizzly Bears"])
            empty = table.draft(who, d, [])
            untaxed = table.draft(who, d, [ace])
            taxed = table.draft(who, d, [bear])
            self.assertTrue(empty["committable"])
            self.assertTrue(untaxed["committable"])
            self.assertEqual(untaxed["costs"], [])
            self.assertTrue(taxed["paymentUnverified"])
            self.assertRegex(taxed["costs"][0], r"Grizzly Bears.*\(\{X\}\{1\}\)")
            table.answer(who, d, [])
            first = view["turn"]
            who, d, _ = table.advance(lambda w, d, v: w == "You" and d["kind"] == "attack" and v["turn"] > first)
            picks = [i for i, label in enumerate(d["options"], 1) if "Fencing Ace" in label]
            self.assertEqual(len(picks), 1)
            table.answer(who, d, picks)
            _, _, after = table.advance(lambda _, d, v: d["kind"] == "play" and v["phase"] == "MAIN2")
            self.assertEqual(next(p for p in after["players"] if p["name"] == "Opponent")["life"], 38)

    def test_taxed_attack_keeps_mains_record_and_replay(self):
        expected = Path(__file__).parent / "fixtures" / "combat-tax-main.json"
        self.assertEqual(native_tax_trace(preview=True), json.loads(expected.read_text())["trace"])

    def test_forge_pays_propaganda_with_damping_sphere_in_the_graveyard(self):
        with table_engine(forecasts=False), scenario() as table:
            who = table.setup({"You": ["Fencing Ace", "Plains", "Plains"], "Opponent": ["Propaganda"]})
            table.run(who, "override", args=["create", "Damping Sphere", "graveyard", "Opponent"])
            who, d, _, picks = table.attack(["Fencing Ace"])
            reply = table.draft(who, d, picks)
            self.assertFalse(reply["committable"])
            self.assertTrue(reply["paymentUnverified"])
            self.assertRegex(reply["costs"][0], r"Fencing Ace.*\(\{2\}\)")
            table.answer(who, d, picks)
            _, _, after = table.advance(lambda _, d, view: d["kind"] == "play" and view["phase"] == "MAIN2")
            opponent = next(p for p in after["players"] if p["name"] == "Opponent")
            self.assertEqual(opponent["life"], 38)
            self.assertIn("Damping Sphere", [c["name"] for c in opponent["graveyard"]])
            you = next(p for p in after["players"] if p["name"] == "You")
            self.assertEqual(sum(c.get("tapped", False) for c in you["battlefield"] if c["name"] == "Plains"), 2)

    def test_reasked_attacks_match_mains_retained_combat_and_outcome(self):
        expected = Path(__file__).parent / "fixtures" / "combat-reask-main.json"
        traces = json.loads(expected.read_text())["traces"]
        for case, (initial, addition) in TAX_REASKS.items():
            with self.subTest(case=case):
                self.assertEqual(native_reask_trace(initial, addition, preview=True), traces[case])
        with self.subTest(case="empty"):
            self.assertEqual(native_empty_reask_trace(preview=True), traces["empty"])

    def test_unpaid_blocker_removal_preserves_the_other_defenders_blocks(self):
        with table_engine(forecasts=False), scenario(SEATS + ("Dack",)) as table:
            table.setup({"You": ["Rumbling Baloth", "Grizzly Bears"],
                         "Opponent": ["Hill Giant"], "Dack": ["Mogg Flunkies", "Qal Sisma Behemoth"]})
            who, d, view, (baloth,) = table.attack(["Rumbling Baloth"])
            bear = table.cards(view)[("You", "Grizzly Bears")]
            table.answer(who, d, [baloth, d["refs"].index(dict(card=bear, to="Dack")) + 1])

            who, d, view = table.advance(lambda who, d, _: who == "Opponent" and d["kind"] == "block")
            table.answer(who, d, table.block_pairs(d, view, ("Hill Giant", "Rumbling Baloth")))
            who, d, view = table.advance(lambda who, d, _: who == "Dack" and d["kind"] == "block")
            ids = table.cards(view)
            self.assertEqual(view["combat"]["blockers"], [
                dict(id=ids[("Opponent", "Hill Giant")], blocking=ids[("You", "Rumbling Baloth")])
            ])
            picks = [d["refs"].index(dict(card=ids[("Dack", name)], blocks=bear)) + 1
                     for name in ("Mogg Flunkies", "Qal Sisma Behemoth")]
            self.assertTrue(table.draft(who, d, picks)["paymentUnverified"])
            table.answer(who, d, picks)

            _, _, after = table.advance(lambda _, d, v: d["kind"] == "play" and v["phase"] == "MAIN2")
            self.assertEqual({p["name"]: p["life"] for p in after["players"]}, {"You": 40, "Opponent": 40, "Dack": 38})
            self.assertEqual([entry["text"] for entry in table.run("Dack", "view")["view"]["unpaidCombatCosts"]],
                             ["Qal Sisma Behemoth did not block Grizzly Bears because its block cost wasn't paid."])

    def test_unpaid_attacker_reports_all_drops_to_the_declarer_only(self):
        with table_engine(forecasts=False), scenario(SEATS + ("Dack",)) as table:
            table.setup({"You": ["Fencing Ace"] + ["Grizzly Bears"] * 63, "Opponent": ["Ghostly Prison"]})
            who, d, _, _ = table.attack()
            picks = [i for i, ref in enumerate(d["refs"], 1) if ref["to"] == "Opponent"]
            self.assertEqual(len(picks), 64)
            reply = table.draft(who, d, picks)
            self.assertTrue(reply["paymentUnverified"])
            self.assertEqual(len(reply["costs"]), 64)
            table.answer(who, d, picks)

            table.advance(lambda _, d, v: d["kind"] == "play" and v["phase"] == "MAIN2")
            message = ("Fencing Ace stayed home, Grizzly Bears stayed home (×63) "
                       "because their attack costs weren't paid.")
            self.assertEqual([entry["text"] for entry in table.run("You", "view")["view"]["unpaidCombatCosts"]], [message])
            for other in ("Opponent", "Dack"):
                view = table.run(other, "view")["view"]
                self.assertNotIn("unpaidCombatCosts", view)
                self.assertIn(message, [entry["text"] for entry in view["log"]])

    def test_unpaid_combat_costs_are_kept_until_the_declarer_acknowledges_them(self):
        with table_engine(forecasts=False), scenario() as table:
            table.setup({"You": ["Fencing Ace", "Grizzly Bears"], "Opponent": ["Ghostly Prison"]})
            for i in range(17):
                who, d, _, picks = table.attack(["Fencing Ace" if i == 0 else "Grizzly Bears"])
                table.answer(who, d, picks)
                table.advance(lambda _, d, v: d["kind"] == "play" and v["phase"] == "MAIN2")

            view = table.run("You", "view")["view"]
            token = view["combatCostToken"]
            notices = view["unpaidCombatCosts"]
            self.assertEqual([notice["id"] for notice in notices], list(range(1, 18)))
            self.assertIn("Fencing Ace", notices[0]["text"])
            with self.assertRaisesRegex(engine.EngineError, "different session"):
                table.run("Opponent", "ack_unpaid_combat_costs", token=token, through=17)
            self.assertEqual(table.run("You", "view")["view"]["unpaidCombatCosts"], notices)
            table.run("You", "ack_unpaid_combat_costs", token=token, through=1)
            self.assertEqual(table.run("You", "view")["view"]["unpaidCombatCosts"], notices[1:])
            table.run("You", "ack_unpaid_combat_costs", token=token, through=17)
            self.assertNotIn("unpaidCombatCosts", table.run("You", "view")["view"])

    def test_unpaid_combat_retry_flood_is_summarized_and_partial_acks_keep_newer_reports(self):
        with table_engine(forecasts=False), scenario() as table:
            table.setup({"You": ["Mogg Flunkies", "Qal Sisma Behemoth"]})
            who, d, _, picks = table.attack(["Mogg Flunkies", "Qal Sisma Behemoth"])
            table.answer(who, d, picks)
            for _ in range(74):
                who, d, _, picks = table.attack(["Qal Sisma Behemoth"])
                table.answer(who, d, picks)
            who, retry, view, _ = table.attack()
            reports = view["unpaidCombatCosts"]
            self.assertEqual(len(reports), 32)
            self.assertEqual(reports[0]["id"], 1)
            self.assertEqual(reports[-1], {"id": 75, "firstId": 32, "text": "44 more unpaid combat declarations."})
            table.run(who, "ack_unpaid_combat_costs", token=view["combatCostToken"], through=32)
            self.assertEqual(table.run(who, "view")["view"]["unpaidCombatCosts"],
                             [{"id": 75, "firstId": 33, "text": "43 more unpaid combat declarations."}])
            table.answer(who, retry, [])
            table.advance(lambda _, d, v: d["kind"] == "play" and v["phase"] == "MAIN2")

    def test_forge_keeps_a_vigilant_attacker_that_pays_another_attackers_tax(self):
        with table_engine(forecasts=False), scenario(SEATS + ("Dack",)) as table:
            table.setup({"You": ["Fencing Ace", "Palladium Myr", "Serra's Blessing"],
                         "Opponent": ["Ghostly Prison"]})
            who, d, view, (ace,) = table.attack(["Fencing Ace"])
            myr = table.cards(view)[("You", "Palladium Myr")]
            myr_attack = d["refs"].index(dict(card=myr, to="Dack")) + 1
            table.answer(who, d, [ace, myr_attack])
            _, _, after = table.advance(lambda _, d, v: d["kind"] == "play" and v["phase"] == "MAIN2")
            players = {p["name"]: p for p in after["players"]}
            self.assertEqual((players["Opponent"]["life"], players["Dack"]["life"]), (38, 38))
            self.assertTrue(next(c for c in players["You"]["battlefield"] if c["id"] == myr)["tapped"])

    def test_forge_keeps_paid_blocks_and_reports_unpaid_blocks(self):
        for can_pay in (False, True):
            with self.subTest(can_pay=can_pay), table_engine(forecasts=False), scenario() as table:
                table.setup({"You": ["Rumbling Baloth"],
                             "Opponent": ["Hipparion"] + (["Plains"] if can_pay else [])})
                who, d, view = table.blocks(["Rumbling Baloth"])
                picks = table.block_pairs(d, view, ("Hipparion", "Rumbling Baloth"))
                reply = table.draft(who, d, picks)
                self.assertTrue(reply["paymentUnverified"])
                self.assertRegex(reply["costs"][0], r"Hipparion.*\(\{1\}\)")
                table.answer(who, d, picks)
                _, _, after = table.advance(lambda _, d, v: d["kind"] == "play" and v["phase"] == "MAIN2")
                opponent = next(p for p in after["players"] if p["name"] == "Opponent")
                self.assertEqual(opponent["life"], 40 if can_pay else 36)
                self.assertEqual([e["text"] for e in table.run("Opponent", "view")["view"].get("unpaidCombatCosts", [])],
                                 [] if can_pay else ["Hipparion did not block Rumbling Baloth because its block cost wasn't paid."])

    def test_prismatic_strands_keeps_the_chosen_color_in_the_forecast(self):
        with table_engine(), scenario() as table:
            who = table.setup({"You": ["Fencing Ace"] + ["Plains"] * 3})
            table.run(who, "override", args=["create", "Prismatic Strands", "hand", "You"])
            table.play_named("You", "Prismatic Strands",
                             lambda v: v["phase"] == "MAIN1" and v["turn"] >= 3,
                             choose=("White",))
            who, d, _, picks = table.attack(["Fencing Ace"])
            result = table.draft(who, d, picks)
            self.assertTrue(result["committable"])
            self.assertEqual(player(result["outcome"], "Opponent")["damage"], 0)
            table.answer(who, d, picks)
            _, _, after = table.advance(lambda _, d, v: d["kind"] == "play" and v["phase"] == "MAIN2")
            self.assertEqual(next(p for p in after["players"] if p["name"] == "Opponent")["life"], 40)

    def test_last_turn_attacks_supply_sentinels_permission_and_okagachi_trigger(self):
        dragon = "O-Kagachi, Vengeful Kami"
        with table_engine(), scenario() as table:
            table.setup({"You": ["Weathered Sentinels", dragon], "Opponent": ["Grizzly Bears"]})
            who, d, v = table.advance(lambda who, d, _: who == "Opponent" and d["kind"] == "attack")
            bear = table.cards(v)[("Opponent", "Grizzly Bears")]
            table.answer(who, d, [d["refs"].index(dict(card=bear, to="You")) + 1])
            who, d, _, (sentinels, kami) = table.attack(["Weathered Sentinels", dragon])
            empty = table.draft(who, d, [])
            self.assertEqual(set(empty["available"]), {sentinels, kami})
            self.assertTrue(table.draft(who, d, [sentinels])["committable"])
            forecast = table.draft(who, d, [kami])
            self.assertTrue(forecast["committable"])
            self.assertTrue(forecast["forecastUnavailable"])
            self.assertNotIn("outcome", forecast)

    def test_kiora_checks_loyalty_history_before_forecasting(self):
        kiora = "Kiora of Salt and Sand"
        with table_engine(), scenario() as table:
            who = table.setup({"You": [kiora] + ["Island"] * 3})
            table.run(who, "override", args=["create", "Jace Beleren", "hand", "You"])
            table.play_named("You", "Jace Beleren", lambda v: v["phase"] == "MAIN1" and v["turn"] >= 3)
            table.play_named("You", "Each player draws a card", lambda v: v["phase"] == "MAIN1")
            who, d, _, picks = table.attack([kiora])
            result = table.draft(who, d, picks)
            self.assertTrue(result["committable"])
            self.assertTrue(result["forecastUnavailable"])
            self.assertNotIn("outcome", result)
            table.answer(who, d, picks)
            _, _, v = table.advance(lambda _, d, v: d["kind"] == "play" and any(
                "can't be blocked" in s["text"] for s in v["stack"]))
            self.assertEqual(v["phase"], "COMBAT_DECLARE_ATTACKERS")

    def test_valor_made_real_keeps_the_second_block_available(self):
        with table_engine(), scenario() as table:
            who = table.setup({"You": ["Grizzly Bears", "Savannah Lions", "Plains"],
                               "Opponent": ["Elite Vanguard"]})
            table.run(who, "override", args=["create", "Valor Made Real", "hand", "You"])
            table.play_named("You", "Valor Made Real",
                             lambda v: v["phase"] == "MAIN1" and v["turn"] >= 3,
                             choose=("Elite Vanguard",))
            who, d, v = table.blocks(["Grizzly Bears", "Savannah Lions"])
            first, second = table.block_pairs(d, v, ("Elite Vanguard", "Grizzly Bears"),
                                             ("Elite Vanguard", "Savannah Lions"))
            self.assertIn(second, table.draft(who, d, [first])["available"])
            both = table.draft(who, d, [first, second])
            self.assertTrue(both["committable"])
            self.assertTrue(both["forecastUnavailable"])
            table.answer(who, d, [first, second])
            _, _, after = table.advance(lambda _, d, v: d["kind"] == "play" and v["phase"] == "MAIN2")
            self.assertEqual(next(p for p in after["players"] if p["name"] == "Opponent")["life"], 40)

    def test_tangle_angler_prunes_the_illegal_bear_block(self):
        with table_engine(), scenario() as table:
            table.setup({"You": ["Grizzly Bears", "Tangle Angler", "Forest"], "Opponent": ["Elite Vanguard"]})
            table.play_named("You", "Target creature blocks", lambda v: v["phase"] == "MAIN1" and v["turn"] >= 3,
                             choose=("Elite Vanguard",))
            who, d, v = table.blocks(["Grizzly Bears", "Tangle Angler"])
            bear, angler = table.block_pairs(d, v, ("Elite Vanguard", "Grizzly Bears"),
                                            ("Elite Vanguard", "Tangle Angler"))
            initial = table.draft(who, d, [])
            self.assertEqual(initial["available"], [angler])
            self.assertEqual(initial["unverified"], [])
            wrong = table.draft(who, d, [bear])
            self.assertFalse(wrong["committable"])
            self.assertNotIn("outcome", wrong)
            with self.assertRaises(engine.EngineError):
                table.run(who, "answer", id=d["id"], answer=[bear])
            self.assertEqual(table.run(who, "view")["decision"]["id"], d["id"])
            self.assertTrue(table.draft(who, d, [angler])["committable"])

    def test_previews_preserve_the_record_shuffle_and_replay(self):
        def line(preview):
            start = engine.request(dict(cmd="start", commanders=["Marath, Will of the Wild"],
                                        main=[[50, "Forest"], [49, "Island"]], opponents=1, seed=121, turns=4))
            session = start["session"]

            def run(cmd, **kwargs):
                return engine.request(dict(cmd=cmd, session=session, **kwargs))

            run("answer", answer=[1])
            for name in ("Fencing Ace", "Fabled Passage"):
                run("override", args=["create", name])
            attacked = shuffled = False
            states = []
            record = Path(start["records"])
            for _ in range(30):
                reply = run("decision")
                d = reply.get("decision")
                if not d:
                    break
                if not attacked and d["kind"] == "attack":
                    state = run("test_preview_state", id=d["id"])
                    states.append(state)
                    if preview:
                        baseline = record.read_bytes()
                        for revision, picks in enumerate(([], [1], [1]), 1):
                            self.assertIn("outcome", run("what_if", id=d["id"], revision=revision, answer=picks))
                        self.assertEqual(record.read_bytes(), baseline)
                        self.assertEqual(run("test_preview_state", id=d["id"]), state)
                    run("answer", answer=[1])
                    attacked = True
                elif attacked and not shuffled and d["kind"] == "play":
                    pick = next(i for i, label in enumerate(d["options"], 1)
                                if label.startswith("Fabled Passage") and "Search" in label)
                    run("answer", answer=[pick])
                    shuffled = True
                elif shuffled and d["kind"] == "play" and d["turn"].startswith("T3"):
                    states.append(run("test_preview_state", id=d["id"]))
                    fork = run("fork", via="replay")
                    try:
                        self.assertEqual(fork["decision"]["options"], d["options"])
                        self.assertNotIn("ids", fork)
                        self.assertGreater(fork["replayed"], 0)
                    finally:
                        engine.request(dict(cmd="end", session=fork["session"]))
                    break
                else:
                    run("answer", answer=CombatTable.default(d))
            else:
                self.fail("the game did not replay after its shuffle")
            self.assertTrue(attacked and shuffled)
            closed = run("end")
            rows = [json.loads(row) for row in Path(closed["records"]).read_text().splitlines()]
            self.assertTrue(any(row.get("t") == "fork" for row in rows))
            # Fork ids are assigned by the server across games.
            return states, [row if row.get("t") != "fork" else {k: v for k, v in row.items() if k != "session"} for row in rows]

        with patch.dict(os.environ, DECKMASTER_TEST_DIAGNOSTICS="true"), table_engine(table=False):
            self.assertEqual(line(False), line(True))

    def test_double_strike_lifelink_and_poison_are_separate_from_life(self):
        with table_engine(), scenario() as table:
            table.setup({"You": ["Fencing Ace", "Knight of Meadowgrain", "Glistener Elf"]})
            who, d, _, picks = table.attack(["Fencing Ace", "Knight of Meadowgrain", "Glistener Elf"])
            preview = table.draft(who, d, picks)
            self.assertTrue(preview["committable"])
            out = preview["outcome"]
            self.assertTrue(out["ifUnblocked"])
            self.assertEqual(player(out, "You")["life"], 2)
            self.assertEqual(player(out, "Opponent"), dict(player="Opponent", damage=5, life=-4, poison=1))

    def test_first_strike_kills_before_regular_damage(self):
        with table_engine(), scenario() as table:
            table.setup({"You": ["Knight of Meadowgrain"], "Opponent": ["Silvercoat Lion"]})
            who, d, view = table.blocks(["Knight of Meadowgrain"])
            picks = table.block_pairs(d, view, ("Silvercoat Lion", "Knight of Meadowgrain"))
            reply = table.draft(who, d, picks)
            self.assertIn("outcome", reply, (reply, engine.LOG.read_text()[-2600:]))
            out = reply["outcome"]
            dead = [p["card"] for p in out["creatures"] if p["died"]]
            self.assertEqual(dead, [table.cards(view)[("Opponent", "Silvercoat Lion")]])
            self.assertEqual(player(out, "You")["life"], 2)

    def test_persistent_prevention_is_included(self):
        with table_engine(), scenario() as table:
            table.setup({"You": ["Fencing Ace", "Forest"], "Opponent": []})
            who, d, _ = table.advance(lambda who, d, view: who == "You" and view["turn"] >= 3
                                      and d["kind"] == "play" and view["phase"] == "MAIN1")
            table.run(who, "override", args=["create", "Fog", "hand"])
            who, d, _ = table.decision()
            fog = next(i for i, label in enumerate(d["options"], 1) if label.startswith("Fog"))
            table.answer(who, d, [fog])
            who, d, _, picks = table.attack(["Fencing Ace"])
            out = table.draft(who, d, picks)["outcome"]
            self.assertEqual(player(out, "Opponent")["damage"], 0)

    def test_deathtouch_trample_uses_lethal_one(self):
        with table_engine(), scenario() as table:
            table.setup({"You": ["Garruk's Companion", "Bow of Nylea"], "Opponent": ["Hill Giant"]})
            who, d, view = table.blocks(["Garruk's Companion"])
            picks = table.block_pairs(d, view, ("Hill Giant", "Garruk's Companion"))
            out = table.draft(who, d, picks)["outcome"]
            self.assertEqual(player(out, "Opponent")["damage"], 2)
            self.assertEqual(sum(c["died"] for c in out["creatures"]), 2)

    def test_required_attack_is_refused_without_ai_substitution(self):
        with table_engine(), scenario() as table:
            table.setup({"You": ["Juggernaut"]})
            who, d, _, picks = table.attack(["Juggernaut"])
            preview = table.draft(who, d, [])
            self.assertFalse(preview["committable"])
            self.assertEqual(preview["available"], picks)
            with self.assertRaisesRegex(engine.EngineError, "attack requirements"):
                table.run(who, "answer", id=d["id"], answer=[])
            self.assertEqual(table.run(who, "view")["decision"]["id"], d["id"])
