'use strict';
// Plays thousands of bot-only hands at many table sizes and checks the rules hold.
const assert = require('assert');
const { Room, buildDeck, trickWinnerIndex, POINTS_PER_DECK } = require('../game');

// Deck setup matches the classic table: 3p drops 2♣, 5p drops 2♣ 2♦, 6p drops all 2s, 7p drops three 2s.
const lbl = (c) => `${c.r}${c.s}`;
assert.deepStrictEqual(buildDeck(3, 1).removed.map(lbl), ['2C']);
assert.deepStrictEqual(buildDeck(4, 1).removed.map(lbl), []);
assert.deepStrictEqual(buildDeck(5, 1).removed.map(lbl), ['2C', '2D']);
assert.deepStrictEqual(buildDeck(6, 1).removed.map(lbl), ['2C', '2D', '2H', '2S']);
assert.deepStrictEqual(buildDeck(7, 1).removed.map(lbl), ['2C', '2D', '2H']);

// Trick winner: trump beats led suit; identical cards → first one wins.
const c = (r, s, d = 0) => ({ card: { r, s, d } });
assert.strictEqual(trickWinnerIndex([c(10, 'H'), c(14, 'H'), c(2, 'S'), c(13, 'C')], 'S'), 2);
assert.strictEqual(trickWinnerIndex([c(10, 'H'), c(14, 'D'), c(13, 'H')], 'S'), 2);
assert.strictEqual(trickWinnerIndex([c(14, 'H', 0), c(14, 'H', 1)], 'S'), 0);

let hands = 0, made = 0, redeals = 0;
for (const n of [3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 15, 20, 25, 40]) {
  for (let game = 0; game < 25; game++) {
    const room = new Room('TEST');
    const host = room.addPlayer('Host');
    for (let i = 1; i < n; i++) room.addPlayer('P' + i, true);
    room.settings.rounds = 4;
    room.act(host.id, { type: 'start' });
    let guard = 0;
    while (room.phase !== 'gameOver') {
      assert(guard++ < 100000, 'game did not finish');
      if (room.phase === 'handEnd') {
        const h = room.hand;
        const total = Object.values(h.captured).reduce((a, b) => a + b, 0);
        assert.strictEqual(total, POINTS_PER_DECK * h.decks, 'all points captured');
        assert(Object.values(h.hands).every((x) => x.length === 0), 'all cards played');
        assert.strictEqual(h.trickNo, h.perPlayer);
        hands++; if (room.result.made) made++;
        room.act(host.id, { type: 'next' });
        continue;
      }
      const who = room.currentActor();
      const before = room.hand.bidding.history.length;
      room.act(who, room.botMove(who));
      if (room.phase === 'bidding' && room.hand.bidding.history.length < before) redeals++;
    }
    // zero-sum check is not expected, but every score must be a multiple of 5
    room.players.forEach((p) => assert.ok(p.score % 5 === 0));
  }
}

// Illegal moves are refused.
{
  const room = new Room('X');
  const a = room.addPlayer('A'); room.addPlayer('B', true); room.addPlayer('C', true); room.addPlayer('D', true);
  assert.throws(() => room.act(room.players[1].id, { type: 'start' }), /host/);
  room.act(a.id, { type: 'start' });
  const notTurn = room.hand.seats.find((id) => id !== room.currentActor());
  assert.throws(() => room.act(notTurn, { type: 'pass' }), /not your turn/);
  assert.throws(() => room.act(room.currentActor(), { type: 'bid', amount: 70 }), /at least/);
  assert.throws(() => room.act(room.currentActor(), { type: 'bid', amount: 77 }), /steps/);
  // drive to play phase and try to break follow-suit
  while (room.phase !== 'playing') { const w = room.currentActor(); room.act(w, room.botMove(w)); }
  const lead = room.currentActor();
  room.act(lead, room.botMove(lead));
  const next = room.currentActor();
  const led = room.hand.trick[0].card.s;
  const myHand = room.hand.hands[next];
  const off = myHand.find((x) => x.s !== led);
  if (off && myHand.some((x) => x.s === led)) assert.throws(() => room.act(next, { type: 'play', cardId: off.id }), /follow/);
  // view never leaks another player's hand
  const v = room.view(next);
  assert(!JSON.stringify(v).includes(JSON.stringify(room.hand.hands[lead][0] || {})) || room.hand.hands[lead].length === 0);
}

console.log(`ok — ${hands} hands played (${made} bids made, ${redeals} all-pass redeals), table sizes 3–40`);
