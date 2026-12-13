'use strict';
// Kaali ki Rani — game rules engine (no networking here).
//
// Rules (after the classic Black Queen):
//  * Cards rank A K Q J 10 … 3 2. Points: Q♠ = 30, each A = 15, each 10 = 10, each 5 = 5
//    (150 points per deck).
//  * Enough decks are shuffled together for the table (1 deck per 7 players by default);
//    the lowest cards (2♣, 2♦, 2♥, 2♠, 3♣ …) are removed so everyone gets the same count.
//  * Bidding starts left of the dealer. Bids go up in 5s; a pass is final for that hand.
//    If everybody passes the same dealer redeals.
//  * The high bidder names trump and calls N cards (by rank + suit). Whoever plays a called
//    card first becomes a secret partner — revealed the moment it hits the table.
//  * The bidder leads. Follow suit if you can; otherwise play anything. Highest trump wins,
//    else highest card of the led suit. Identical cards (multi-deck): the first one played wins.
//  * Bidder + partners make the bid → each of them scores +bid. Fall short → each scores −bid.

const crypto = require('crypto');

const SUITS = ['S', 'H', 'C', 'D'];
const SUIT_SYM = { S: '♠', H: '♥', C: '♣', D: '♦' };
const SUIT_NAME = { S: 'Spades', H: 'Hearts', C: 'Clubs', D: 'Diamonds' };
const POINTS_PER_DECK = 150;
const BID_STEP = 5;

const rankName = (r) => ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[r] || String(r));
const cardLabel = (c) => rankName(c.r) + SUIT_SYM[c.s];
const isRani = (c) => c.r === 12 && c.s === 'S';
function cardPoints(c) {
  if (isRani(c)) return 30;
  if (c.r === 14) return 15;
  if (c.r === 10) return 10;
  if (c.r === 5) return 5;
  return 0;
}

const defaultDecks = (n) => Math.max(1, Math.ceil(n / 7));
const defaultPartners = (n) => Math.max(0, Math.floor(n / 2) - 1);
const randInt = (n) => crypto.randomInt(n);
const roundTo = (x, step) => Math.round(x / step) * step;

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Builds the shuffled deck for nPlayers using `decks` decks, removing the lowest
// non-scoring cards so it divides evenly.
function buildDeck(nPlayers, decks) {
  const cards = [];
  for (let d = 0; d < decks; d++)
    for (const s of SUITS) for (let r = 2; r <= 14; r++) cards.push({ r, s, d, id: `${r}${s}${d}` });
  let extra = cards.length % nPlayers;
  const removed = [];
  const order = ['C', 'D', 'H', 'S'];
  for (let r = 2; r <= 14 && extra > 0; r++) {
    if (cardPoints({ r, s: 'C' }) > 0) continue;
    for (const s of order) for (let d = 0; d < decks && extra > 0; d++) {
      const i = cards.findIndex((c) => c.r === r && c.s === s && c.d === d);
      removed.push(cards.splice(i, 1)[0]);
      extra--;
    }
  }
  return { cards: shuffle(cards), removed };
}

// Highest trump wins, else highest of led suit; ties go to the earlier card.
function trickWinnerIndex(plays, trump) {
  let best = 0;
  for (let i = 1; i < plays.length; i++) {
    const a = plays[best].card, b = plays[i].card;
    if (b.s === a.s ? b.r > a.r : b.s === trump) best = i;
  }
  return best;
}

function legalCards(hand, trick) {
  if (!trick.length) return hand.slice();
  const led = trick[0].card.s;
  const follow = hand.filter((c) => c.s === led);
  return follow.length ? follow : hand.slice();
}

function sortHand(hand, trump) {
  const order = trump ? [trump, ...SUITS.filter((s) => s !== trump)] : SUITS;
  return hand.slice().sort((a, b) => order.indexOf(a.s) - order.indexOf(b.s) || b.r - a.r || a.d - b.d);
}

class GameError extends Error {}
const fail = (msg) => { throw new GameError(msg); };

const newId = () => crypto.randomBytes(6).toString('hex');
const BOT_NAMES = ['Bholu', 'Chintu', 'Pinky', 'Golu', 'Munni', 'Pappu', 'Babli', 'Tinku', 'Dolly', 'Bunty', 'Sweety', 'Monu'];

class Room {
  constructor(code, onChange = () => {}) {
    this.code = code;
    this.onChange = onChange;
    this.players = [];
    this.hostId = null;
    this.phase = 'lobby'; // lobby | bidding | calling | playing | handEnd | gameOver
    this.settings = { rounds: 0, decks: 0, partners: -1 }; // 0 / -1 = automatic
    this.handNo = 0;
    this.dealerId = null;
    this.hand = null;
    this.result = null;
    this.history = [];
    this.log = [];
    this.touched = Date.now();
  }

  // ---------- players ----------
  player(id) { return this.players.find((p) => p.id === id); }
  name(id) { const p = this.player(id); return p ? p.name : '?'; }
  addLog(text) { this.log.push({ t: Date.now(), text }); if (this.log.length > 80) this.log.shift(); }

  addPlayer(rawName, isBot = false) {
    let base = String(rawName || '').replace(/\s+/g, ' ').trim().slice(0, 18) || 'Player';
    let name = base, k = 2;
    while (this.players.some((p) => p.status !== 'left' && p.name.toLowerCase() === name.toLowerCase())) name = `${base} ${k++}`;
    const p = { id: newId(), token: newId() + newId(), name, score: 0, isBot, conns: 0, status: 'active', joinedAt: Date.now() };
    this.players.push(p);
    if (!this.hostId && !isBot) this.hostId = p.id;
    this.addLog(`${name}${isBot ? ' (bot)' : ''} joined${this.inGame() ? ' — will be dealt in next hand' : ''}.`);
    return p;
  }

  inGame() { return ['bidding', 'calling', 'playing'].includes(this.phase); }
  activePlayers() { return this.players.filter((p) => p.status === 'active'); }
  inHand(id) { return !!(this.hand && this.hand.seats.includes(id)); }

  removePlayer(id, why) {
    const p = this.player(id);
    if (!p || p.status === 'left') return;
    p.status = 'left'; // mid-hand, a bot finishes their cards
    if (this.phase === 'lobby') this.players = this.players.filter((x) => x.id !== id);
    this.addLog(`${p.name} ${why}.${this.inGame() && this.inHand(id) ? ' A bot will play their cards this hand.' : ''}`);
    if (this.hostId === id) {
      const next = this.players.find((x) => x.status === 'active' && !x.isBot);
      this.hostId = next ? next.id : null;
      if (next) this.addLog(`${next.name} is now the host.`);
    }
  }

  // ---------- hand lifecycle ----------
  config(n) {
    const decks = this.settings.decks || defaultDecks(n);
    const partners = this.settings.partners >= 0 ? Math.min(this.settings.partners, n - 2 >= 0 ? n - 2 : 0) : defaultPartners(n);
    return { decks, partners };
  }

  startHand() {
    const seated = this.activePlayers();
    const n = seated.length;
    if (n < 3) fail('Need at least 3 players.');
    const { decks, partners } = this.config(n);
    if (Math.floor((52 * decks) / n) < 4) fail(`Too few cards: use more decks for ${n} players.`);

    // dealer rotates clockwise among seated players
    let dealerIdx = 0;
    if (this.dealerId) {
      const prevIdx = this.players.findIndex((p) => p.id === this.dealerId);
      for (let k = 1; k <= this.players.length; k++) {
        const cand = this.players[(prevIdx + k) % this.players.length];
        if (cand.status === 'active') { dealerIdx = seated.indexOf(cand); break; }
      }
    } else dealerIdx = randInt(n);
    const seats = seated.map((p) => p.id);
    this.dealHand(seats, dealerIdx, decks, partners);
    this.handNo++;
    this.addLog(`Hand ${this.handNo}: ${this.name(seats[dealerIdx])} deals ${this.hand.perPlayer} cards each (${decks} deck${decks > 1 ? 's' : ''}).`);
  }

  dealHand(seats, dealerIdx, decks, partners) {
    const n = seats.length;
    const { cards, removed } = buildDeck(n, decks);
    const hands = Object.fromEntries(seats.map((id) => [id, []]));
    cards.forEach((c, i) => hands[seats[(dealerIdx + 1 + i) % n]].push(c));
    const total = POINTS_PER_DECK * decks;
    this.dealerId = seats[dealerIdx];
    this.hand = {
      seats, dealerIdx, decks, partners, totalPoints: total,
      minBid: roundTo(total / 2, BID_STEP), maxBid: total,
      perPlayer: cards.length / n, removed,
      hands,
      bidding: { turn: (dealerIdx + 1) % n, highBid: 0, highBidder: null, passed: [], history: [] },
      bid: 0, bidder: null, trump: null, calls: [],
      trick: [], turn: null, lastTrick: null, trickNo: 0,
      captured: Object.fromEntries(seats.map((id) => [id, 0])),
      tricks: Object.fromEntries(seats.map((id) => [id, 0])),
    };
    this.phase = 'bidding';
    this.result = null;
  }

  currentActor() {
    const h = this.hand;
    if (!h) return null;
    if (this.phase === 'bidding') return h.seats[h.bidding.turn];
    if (this.phase === 'calling') return h.bidder;
    if (this.phase === 'playing') return h.seats[h.turn];
    return null;
  }

  // ---------- actions ----------
  act(pid, msg) {
    const p = this.player(pid);
    if (!p) fail('You are not in this room.');
    const isHost = pid === this.hostId;
    const needHost = () => { if (!isHost) fail('Only the host can do that.'); };
    const needTurn = () => { if (this.currentActor() !== pid) fail("It's not your turn."); };
    const h = this.hand;
    this.touched = Date.now();

    switch (msg.type) {
      case 'settings': {
        needHost();
        if (this.inGame()) fail('Change settings between hands.');
        const s = this.settings;
        if (msg.rounds !== undefined) s.rounds = Math.max(0, Math.min(100, parseInt(msg.rounds, 10) || 0));
        if (msg.decks !== undefined) s.decks = Math.max(0, Math.min(10, parseInt(msg.decks, 10) || 0));
        if (msg.partners !== undefined) { const v = parseInt(msg.partners, 10); s.partners = Number.isNaN(v) ? -1 : Math.max(-1, Math.min(20, v)); }
        break;
      }
      case 'addBot': {
        needHost();
        const used = new Set(this.players.map((x) => x.name));
        const nm = BOT_NAMES.find((b) => !used.has(b + ' 🤖')) || 'Bot';
        this.addPlayer(nm + ' 🤖', true);
        break;
      }
      case 'kick': {
        needHost();
        if (msg.target === pid) fail("You can't remove yourself — use Leave.");
        this.removePlayer(msg.target, 'was removed by the host');
        break;
      }
      case 'makeHost': {
        needHost();
        const t = this.player(msg.target);
        if (!t || t.isBot || t.status !== 'active') fail('Pick a human player.');
        this.hostId = t.id;
        this.addLog(`${t.name} is now the host.`);
        break;
      }
      case 'leave':
        this.removePlayer(pid, 'left');
        break;
      case 'start':
        needHost();
        if (this.phase !== 'lobby') fail('Game already started.');
        this.startHand();
        break;
      case 'next':
        needHost();
        if (this.phase !== 'handEnd') fail('The hand is not over yet.');
        if (this.settings.rounds && this.handNo >= this.settings.rounds) { this.endGame(); break; }
        this.startHand();
        break;
      case 'endGame':
        needHost();
        if (this.phase !== 'handEnd') fail('Finish the hand first.');
        this.endGame();
        break;
      case 'newGame':
        needHost();
        if (this.phase !== 'gameOver') fail('Game is still going.');
        this.players = this.players.filter((x) => x.status === 'active');
        this.players.forEach((x) => (x.score = 0));
        this.history = []; this.handNo = 0; this.dealerId = null; this.hand = null; this.result = null;
        this.phase = 'lobby';
        this.addLog('New game! Waiting for the host to start.');
        break;
      case 'nudge': {
        needHost();
        const who = this.currentActor();
        if (!who) fail('Nobody to nudge.');
        this.addLog(`Host auto-played for ${this.name(who)}.`);
        this.act(who, this.botMove(who));
        return;
      }
      case 'bid': case 'pass': {
        if (this.phase !== 'bidding') fail('Bidding is closed.');
        needTurn();
        const b = h.bidding;
        if (msg.type === 'pass') {
          b.passed.push(pid);
          b.history.push({ pid, amount: null });
          this.addLog(`${p.name} passes.`);
        } else {
          const amt = parseInt(msg.amount, 10);
          const min = b.highBid ? b.highBid + BID_STEP : h.minBid;
          if (!Number.isFinite(amt) || amt % BID_STEP) fail(`Bids go in steps of ${BID_STEP}.`);
          if (amt < min) fail(`Bid at least ${min}.`);
          if (amt > h.maxBid) fail(`Max bid is ${h.maxBid}.`);
          b.highBid = amt; b.highBidder = pid;
          b.history.push({ pid, amount: amt });
          this.addLog(`${p.name} bids ${amt}.`);
        }
        this.advanceBidding();
        break;
      }
      case 'declare': {
        if (this.phase !== 'calling') fail('Not time to call trump.');
        needTurn();
        if (!SUITS.includes(msg.trump)) fail('Pick a trump suit.');
        const calls = Array.isArray(msg.calls) ? msg.calls : [];
        if (calls.length !== h.partners) fail(`Call exactly ${h.partners} card${h.partners === 1 ? '' : 's'}.`);
        const seen = new Set();
        const deckHas = (r, s) => Object.values(h.hands).some((hh) => hh.some((c) => c.r === r && c.s === s));
        for (const c of calls) {
          const r = parseInt(c.r, 10);
          if (!(r >= 2 && r <= 14) || !SUITS.includes(c.s)) fail('Bad card.');
          if (seen.has(r + c.s)) fail('Call different cards.');
          if (!deckHas(r, c.s)) fail(`${rankName(r)}${SUIT_SYM[c.s]} is not in play this hand.`);
          seen.add(r + c.s);
        }
        h.trump = msg.trump;
        h.calls = calls.map((c) => ({ r: parseInt(c.r, 10), s: c.s, claimedBy: null }));
        h.turn = h.seats.indexOf(pid);
        this.phase = 'playing';
        this.addLog(`${p.name} bid ${h.bid}: trump is ${SUIT_SYM[h.trump]} ${SUIT_NAME[h.trump]}` +
          (h.calls.length ? `; partner card${h.calls.length > 1 ? 's' : ''}: ${h.calls.map(cardLabel).join(', ')}.` : '; playing alone.'));
        break;
      }
      case 'play': {
        if (this.phase !== 'playing') fail('Not time to play cards.');
        needTurn();
        const hand = h.hands[pid];
        const card = hand.find((c) => c.id === msg.cardId);
        if (!card) fail("That card isn't in your hand.");
        if (!legalCards(hand, h.trick).includes(card)) fail(`You must follow ${SUIT_NAME[h.trick[0].card.s].toLowerCase()}.`);
        hand.splice(hand.indexOf(card), 1);
        h.trick.push({ pid, card });
        const call = h.calls.find((c) => !c.claimedBy && c.r === card.r && c.s === card.s);
        if (call) {
          call.claimedBy = pid;
          this.addLog(pid === h.bidder
            ? `${p.name} played their own called card ${cardLabel(card)}.`
            : `🤝 ${p.name} played ${cardLabel(card)} — revealed as ${this.name(h.bidder)}'s partner!`);
        }
        if (h.trick.length === h.seats.length) this.finishTrick();
        else h.turn = (h.turn + 1) % h.seats.length;
        break;
      }
      default:
        fail('Unknown action.');
    }
    this.onChange();
  }

  advanceBidding() {
    const h = this.hand, b = h.bidding, n = h.seats.length;
    const live = h.seats.filter((id) => !b.passed.includes(id));
    if (live.length === 0) {
      this.addLog('Everyone passed — reshuffling, same dealer.');
      this.dealHand(h.seats, h.dealerIdx, h.decks, h.partners);
      return;
    }
    if (b.highBidder && (live.length === 1 || b.highBid >= h.maxBid)) {
      h.bid = b.highBid; h.bidder = b.highBidder;
      this.phase = 'calling';
      this.addLog(`${this.name(h.bidder)} wins the bid at ${h.bid}.`);
      return;
    }
    let t = b.turn;
    do { t = (t + 1) % n; } while (b.passed.includes(h.seats[t]));
    b.turn = t;
  }

  finishTrick() {
    const h = this.hand;
    const wi = trickWinnerIndex(h.trick, h.trump);
    const winner = h.trick[wi].pid;
    const pts = h.trick.reduce((s, x) => s + cardPoints(x.card), 0);
    h.captured[winner] += pts;
    h.tricks[winner]++;
    h.trickNo++;
    h.lastTrick = { plays: h.trick, winner, points: pts, no: h.trickNo };
    h.trick = [];
    h.turn = h.seats.indexOf(winner);
    if (h.hands[winner].length === 0) this.scoreHand();
  }

  scoreHand() {
    const h = this.hand;
    const team = [h.bidder, ...h.calls.map((c) => c.claimedBy).filter((id) => id && id !== h.bidder)];
    const uniq = [...new Set(team)];
    const teamPoints = uniq.reduce((s, id) => s + h.captured[id], 0);
    const made = teamPoints >= h.bid;
    const deltas = {};
    for (const id of uniq) {
      deltas[id] = made ? h.bid : -h.bid;
      const p = this.player(id);
      if (p) p.score += deltas[id];
    }
    this.result = { handNo: this.handNo, bidder: h.bidder, bid: h.bid, trump: h.trump, team: uniq, teamPoints, made, deltas, captured: { ...h.captured }, total: h.totalPoints };
    this.history.push({ ...this.result, names: Object.fromEntries(h.seats.map((id) => [id, this.name(id)])) });
    this.addLog(made
      ? `✅ ${uniq.map((id) => this.name(id)).join(' + ')} made it with ${teamPoints}/${h.bid}! +${h.bid} each.`
      : `❌ ${uniq.map((id) => this.name(id)).join(' + ')} fell short: ${teamPoints}/${h.bid}. −${h.bid} each.`);
    this.phase = 'handEnd';
  }

  endGame() {
    this.phase = 'gameOver';
    const best = [...this.players].sort((a, b) => b.score - a.score)[0];
    if (best) this.addLog(`🏆 Game over — ${best.name} wins with ${best.score}!`);
  }

  // ---------- bots / auto-play ----------
  needsAuto() {
    const id = this.currentActor();
    const p = id && this.player(id);
    return p && (p.isBot || p.status === 'left') ? id : null;
  }

  botMove(pid) {
    const h = this.hand;
    const hand = h.hands[pid];
    if (this.phase === 'bidding') {
      const n = h.seats.length;
      const share = h.totalPoints / n;
      const mine = hand.reduce((s, c) => s + cardPoints(c), 0);
      const power = hand.filter((c) => c.r >= 13).length * 6 + hand.filter((c) => c.r === 12).length * 2;
      const bySuit = SUITS.map((s) => hand.filter((c) => c.s === s).length);
      const longest = Math.max(...bySuit) - h.perPlayer / 4;
      const strength = (mine + power + longest * 6 - share) / share; // ~0 for an average hand
      const limit = Math.min(h.maxBid, roundTo(h.minBid + strength * h.totalPoints * 0.08, BID_STEP));
      const next = h.bidding.highBid ? h.bidding.highBid + BID_STEP : h.minBid;
      const forced = !h.bidding.highBidder && h.bidding.passed.length === n - 1; // last to speak, nobody bid
      if (next <= limit || (forced && next === h.minBid && strength > -0.3)) return { type: 'bid', amount: next };
      return { type: 'pass' };
    }
    if (this.phase === 'calling') return { type: 'declare', ...this.suggestDeclare(pid) };
    if (this.phase === 'playing') return { type: 'play', cardId: this.botCard(pid).id };
    return null;
  }

  suggestDeclare(pid) {
    const h = this.hand, hand = h.hands[pid];
    const score = (s) => hand.filter((c) => c.s === s).reduce((t, c) => t + 1 + Math.max(0, c.r - 9) * 0.4, 0);
    const trump = [...SUITS].sort((a, b) => score(b) - score(a))[0];
    const inPlay = (r, s) => Object.values(h.hands).some((hh) => hh.some((c) => c.r === r && c.s === s));
    const held = (r, s) => hand.filter((c) => c.r === r && c.s === s).length >= h.decks;
    const wish = [[14, trump], [12, 'S'], ...SUITS.filter((s) => s !== trump).map((s) => [14, s]), [13, trump],
      ...SUITS.filter((s) => s !== trump).map((s) => [13, s]), [12, trump], [10, trump],
      ...SUITS.flatMap((s) => [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2].map((r) => [r, s]))];
    const calls = [];
    for (const [r, s] of wish) {
      if (calls.length >= h.partners) break;
      if (!inPlay(r, s) || held(r, s) || calls.some((c) => c.r === r && c.s === s)) continue;
      calls.push({ r, s });
    }
    return { trump, calls };
  }

  botCard(pid) {
    const h = this.hand, hand = h.hands[pid];
    const legal = legalCards(hand, h.trick);
    const pts = (c) => cardPoints(c);
    const low = (arr) => arr.slice().sort((a, b) => pts(a) - pts(b) || (a.s === h.trump) - (b.s === h.trump) || a.r - b.r)[0];
    const knownTeam = this.knownTeam(pid);
    if (!h.trick.length) {
      const aces = legal.filter((c) => c.r === 14 && c.s !== h.trump);
      if (aces.length) return aces[0];
      const safe = legal.filter((c) => !pts(c));
      return low(safe.length ? safe : legal);
    }
    const wi = trickWinnerIndex(h.trick, h.trump);
    const winning = h.trick[wi];
    const last = h.trick.length === h.seats.length - 1;
    if (knownTeam.has(winning.pid) && (last || winning.card.r >= 13 || winning.card.s === h.trump)) {
      // ally is winning: feed them points
      return legal.slice().sort((a, b) => pts(b) - pts(a) || a.r - b.r)[0];
    }
    const winners = legal.filter((c) => trickWinnerIndex([...h.trick, { pid, card: c }], h.trump) === h.trick.length);
    const trickPts = h.trick.reduce((s, x) => s + pts(x.card), 0);
    if (winners.length && (trickPts > 0 || last || winners.some((c) => c.s !== h.trump))) {
      const sorted = winners.slice().sort((a, b) => (a.s === h.trump) - (b.s === h.trump) || a.r - b.r);
      return last ? sorted.sort((a, b) => pts(b) - pts(a))[0] : sorted[0];
    }
    return low(legal);
  }

  // who this player knows to be on their side
  knownTeam(pid) {
    const h = this.hand, set = new Set();
    const iAmPartner = h.calls.some((c) => c.claimedBy === pid) ||
      (pid !== h.bidder && h.hands[pid].some((c) => h.calls.some((k) => !k.claimedBy && k.r === c.r && k.s === c.s)) && h.decks === 1);
    const revealed = h.calls.map((c) => c.claimedBy).filter(Boolean);
    if (pid === h.bidder || iAmPartner) { set.add(h.bidder); revealed.forEach((id) => set.add(id)); }
    set.delete(pid);
    return set;
  }

  // ---------- what one player may see ----------
  view(pid) {
    const h = this.hand;
    const me = this.player(pid);
    const visible = this.players.filter((p) => p.status !== 'left' || this.inHand(p.id));
    return {
      code: this.code, you: pid, hostId: this.hostId, phase: this.phase, handNo: this.handNo,
      settings: this.settings,
      auto: this.config(Math.max(3, this.activePlayers().length)),
      players: visible.map((p) => ({
        id: p.id, name: p.name, score: p.score, isBot: p.isBot, online: p.isBot || p.conns > 0,
        status: p.status, inHand: this.inHand(p.id),
        cards: h && h.hands[p.id] ? h.hands[p.id].length : null,
        captured: h && h.captured[p.id] !== undefined ? h.captured[p.id] : null,
        tricks: h && h.tricks[p.id] !== undefined ? h.tricks[p.id] : null,
      })),
      actor: this.currentActor(),
      hand: h && {
        seats: h.seats, dealer: h.seats[h.dealerIdx], decks: h.decks, partners: h.partners,
        totalPoints: h.totalPoints, minBid: h.minBid, maxBid: h.maxBid, step: BID_STEP, perPlayer: h.perPlayer,
        removed: h.removed.map(cardLabel),
        bidding: this.phase === 'bidding' ? { ...h.bidding } : null,
        bidHistory: h.bidding.history,
        bid: h.bid, bidder: h.bidder, trump: h.trump,
        calls: h.calls.map((c) => ({ r: c.r, s: c.s, claimedBy: c.claimedBy })),
        trick: h.trick, lastTrick: h.lastTrick, trickNo: h.trickNo,
      },
      myHand: h && h.hands[pid] ? sortHand(h.hands[pid], h.trump) : [],
      suggestion: this.phase === 'calling' && h.bidder === pid ? this.suggestDeclare(pid) : null,
      result: this.result,
      history: this.history.map((x) => ({ handNo: x.handNo, bidder: x.names[x.bidder], bid: x.bid, made: x.made, teamPoints: x.teamPoints, team: x.team.map((id) => x.names[id]), trump: x.trump })),
      log: this.log.slice(-40),
      meStatus: me ? me.status : 'left',
    };
  }
}

module.exports = { Room, GameError, buildDeck, cardPoints, trickWinnerIndex, legalCards, defaultDecks, defaultPartners, POINTS_PER_DECK };
