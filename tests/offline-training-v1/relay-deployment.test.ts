import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../../src/candidates/offline-training-v1/sim/game.js';
import { squadSpecs } from '../../src/candidates/offline-training-v1/session/squads.js';
import { TrainingMatch } from '../../src/candidates/offline-training-v1/session/match.js';
import { relayAttackBrief } from '../../src/candidates/offline-training-v1/ui/relay-deployment.js';
import { matchCopy } from '../../src/candidates/offline-training-v1/ui/match-panel.js';

test('pilot deployment assigns the actual squad role before entering; baseline, defence and settled states are untouched', async () => {
  const game = await Game.create(1, squadSpecs('easy'), {}, { formation: 'squads-v1' });
  try {
    const state = game.state, player = state.actors.find(a => a.id === 'player')!;
    const carrier = state.actors.find(a => a.id === state.bomb.carrier)!, match = new TrainingMatch();
    assert.notEqual(carrier.id, player.id);
    assert.match(relayAttackBrief(true, state, player)!, /队友携带信标.*金色队友箭头.*不用按 E/);
    assert.match(matchCopy(state, player, match.summary, true).description, /只有携带者能安放/);
    assert.match(relayAttackBrief(true, state, carrier)!, /你携带信标.*停稳后按住 E/);
    assert.equal(relayAttackBrief(false, state, player), null);
    assert.match(matchCopy(state, player, match.summary).description, /三条路线/);
    assert.equal(relayAttackBrief(true, state, state.actors.find(a => a.side === 'defend')!), null);
    assert.equal(relayAttackBrief(true, {...state, actors: [player, carrier]}, player), null);
    assert.equal(relayAttackBrief(true, state, {...player, hp: 0}), null);
    assert.equal(relayAttackBrief(true, {...state, phase: 'over'}, player), null);
    assert.equal(relayAttackBrief(true, {...state, bomb: {...state.bomb, planted: true}}, player), null);
    assert.match(relayAttackBrief(true, {...state, bomb: {...state.bomb, carrier: null}}, player)!, /自动拾取/);
  } finally { game.dispose(); }
});
