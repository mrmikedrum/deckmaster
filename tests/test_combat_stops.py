"""A person's combat through a client: beginning of combat previews the attack, and stated answers are on the record."""
import json
import pathlib
import socket
import threading
import unittest
from contextlib import contextmanager

from deckmaster import engine, game
from tests.protocol_capture import table_engine


@contextmanager
def combat_table():
    stopped = threading.Event()
    worker = None
    try:
        with table_engine():
            with socket.socket() as port:
                port.bind(('127.0.0.1', 0))
                available = port.getsockname()[1]
            opened = engine.request({'cmd': 'table', 'people': 0, 'port': available, 'seats': [
                {'name': 'You', 'commanders': ['Marath, Will of the Wild'], 'main': [[99, 'Forest']],
                 'watch': True, 'seed': 119},
                {'name': 'Opponent', 'commanders': ["Atraxa, Praetors' Voice"], 'main': [[99, 'Forest']],
                 'ask': [], 'seed': 120}]})
            sid, other = opened['seats']['You'], opened['seats']['Opponent']

            def ai():
                while not stopped.is_set():
                    try:
                        r = engine.request({'cmd': 'decision', 'session': other})
                        if 'over' in r:
                            return
                        if r.get('decision') and not stopped.is_set():
                            engine.request({'cmd': 'answer', 'session': other, 'defer': True})
                    except (engine.EngineError, OSError):
                        return

            worker = threading.Thread(target=ai, daemon=True)
            worker.start()
            try:
                yield sid
            finally:
                stopped.set()
    finally:
        if worker:
            worker.join(timeout=10)


@unittest.skipUnless(engine.FORGE_BUILD.exists(), 'requires installed Forge')
class CombatStopsTest(unittest.TestCase):
    def test_watched_combat_offers_mutavault_before_there_are_attackers(self):
        with combat_table() as sid:
            engine.request({'cmd': 'decision', 'session': sid})
            engine.request({'cmd': 'answer', 'session': sid, 'answer': [1]})
            for args in (['create', 'Forest'], ['create', 'Mutavault'], ['untap', 'Forest'], ['untap', 'Mutavault']):
                engine.request({'cmd': 'override', 'session': sid, 'args': args})
            ready = engine.request({'cmd': 'view', 'session': sid})
            self.assertTrue(any('Mutavault' in o and 'creature' in o for o in ready['decision']['options']), ready['decision'])
            engine.request({'cmd': 'answer', 'session': sid, 'answer': [1]})
            reply = engine.request({'cmd': 'view', 'session': sid})
            self.assertEqual(reply['view']['phase'], 'COMBAT_BEGIN', reply.get('decision'))
            self.assertFalse(reply['decision'].get('ahead'))
            self.assertTrue(any('Mutavault' in o and 'creature' in o for o in reply['decision']['options']))

    def test_unwatched_stops_all_keeps_mana_only_priority(self):
        with table_engine(table=False):
            sid = engine.request({'cmd': 'start', 'opponents': 1, 'stops': 'all', 'seed': 11,
                                  'commanders': ['Marath, Will of the Wild'], 'main': [[99, 'Forest']]})['session']
            engine.request({'cmd': 'answer', 'session': sid, 'answer': [1]})
            for card in ('Springleaf Drum', 'Ornithopter'):
                engine.request({'cmd': 'override', 'session': sid, 'args': ['create', card]})
            engine.request({'cmd': 'answer', 'session': sid, 'answer': [1]})
            reply = engine.request({'cmd': 'view', 'session': sid})
            self.assertEqual(reply['view']['phase'], 'COMBAT_BEGIN')
            self.assertEqual(reply['decision']['kind'], 'play')
            self.assertTrue(any(ref.get('mana') for ref in reply['decision']['refs']))

    def test_beginning_of_combat_previews_the_attack_and_a_stated_answer_is_recorded(self):
        with combat_table() as sid:
            def send(picks, **more):
                return engine.request(dict(more, cmd='answer', session=sid, answer=picks))

            r = send([1])  # keep
            for args in (['create', 'Grizzly Bears'], ['create', 'Forest'], ['untap', 'Forest'],
                         ['create', 'Giant Growth', 'hand'], ['create', 'Jace Beleren', 'battlefield', 'Opponent'],
                         ['counter', 'Jace Beleren', 'LOYALTY', '+8']):
                r = engine.request({'cmd': 'override', 'session': sid, 'args': args})
            # Pass through to my next combat: the Bears are summoning sick until then, so no stop offers an attack.
            for _ in range(40):
                d = r['decision']
                if d['kind'] == 'play' and d.get('ahead'):
                    break
                self.assertNotEqual(d['kind'], 'attack', 'the attack was asked with no beginning-of-combat stop')
                r = send([1] if d['kind'] == 'play' else list(range(1, d['min'] + 1)))
            else:
                self.fail('no beginning-of-combat stop previewed the attack')
            view = engine.request({'cmd': 'view', 'session': sid})['view']
            self.assertEqual(view['phase'], 'COMBAT_BEGIN')
            self.assertGreater(view['combat']['ordinal'], 0)
            self.assertEqual(view['combat']['attackers'], [])
            bears = next(c['id'] for p in view['players'] for c in p['battlefield'] if c['name'] == 'Grizzly Bears')
            ahead = d['ahead']
            self.assertEqual(ahead['kind'], 'attack')
            self.assertIn({'card': bears, 'to': 'Opponent'}, ahead['refs'])
            # it is a stop because there is something to do there besides tapping for mana
            self.assertTrue(any(o.startswith('Giant Growth') for o in d['options']))

            # The client passes the stop for the person and answers the attack from what they stated.
            r = send([1], by='stated')
            d = r['decision']
            self.assertEqual(d['kind'], 'attack')
            attack_view = engine.request({'cmd': 'view', 'session': sid})['view']
            self.assertEqual(attack_view['combat']['ordinal'], view['combat']['ordinal'])
            self.assertEqual(d['refs'], ahead['refs'])
            walker = next(c['id'] for p in view['players'] for c in p['battlefield'] if c['name'] == 'Jace Beleren')
            self.assertIn({'card': bears, 'to': walker, 'defending': 'Opponent'}, d['refs'])
            r = send([d['refs'].index({'card': bears, 'to': 'Opponent'}) + 1], by='stated')
            # Attackers declared and something to do: priority in my declare-attackers step.
            d = r['decision']
            view = engine.request({'cmd': 'view', 'session': sid})['view']
            self.assertEqual((d['kind'], view['phase']), ('play', 'COMBAT_DECLARE_ATTACKERS'))
            self.assertIsNone(d.get('ahead'))
            facts = [json.loads(line) for line in pathlib.Path(r['records']).read_text().splitlines()]
            stated = [f['kind'] for f in facts if f.get('t') == 'decision' and f.get('by') == 'stated']
            self.assertEqual(stated, ['play', 'attack'])
            self.assertFalse(view['combat']['blocksDeclared'])
            send([1])
            reply = engine.request({'cmd': 'view', 'session': sid})
            snap = game.snapshot(reply, 1, {})
            self.assertEqual(snap['view']['phase'], 'COMBAT_DECLARE_BLOCKERS')
            self.assertEqual(snap['view']['combat']['blockers'], [])
            self.assertTrue(snap['view']['combat']['blocksDeclared'])


if __name__ == '__main__':
    unittest.main()
