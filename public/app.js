'use strict';
// Kaali ki Rani — browser client. Renders whatever state the server pushes.

const $app = document.getElementById('app');
const SUITS = ['S', 'H', 'C', 'D'];
const SYM = { S: '♠', H: '♥', C: '♣', D: '♦' };
const SNAME = { S: 'Spades', H: 'Hearts', C: 'Clubs', D: 'Diamonds' };
const rn = (r) => ({ 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[r] || String(r));
const isRed = (s) => s === 'H' || s === 'D';
const pts = (c) => (c.r === 12 && c.s === 'S' ? 30 : c.r === 14 ? 15 : c.r === 10 ? 10 : c.r === 5 ? 5 : 0);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const suitHTML = (s) => `<span class="${isRed(s) ? 'suit-red' : ''}">${SYM[s]}</span>`;
const labelHTML = (c) => `${rn(c.r)}${suitHTML(c.s)}`;

let session = JSON.parse(localStorage.getItem('kkr-session') || 'null');
let S = null; // latest state from the server
let es = null;
let online = true;
const ui = { sel: null, tab: 'scores', bidKey: null, bidVal: 0, declKey: null, trump: null, calls: [], rules: false, busy: false };

// ---------------------------------------------------------------- helpers
function toast(msg, err = false) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = ''), 2600);
}

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

async function act(type, extra = {}) {
  if (!session) return;
  try {
    await post('/api/action', { code: session.code, token: session.token, type, ...extra });
  } catch (e) {
    toast(e.message, true);
  }
}

function hue(str) {
  let h = 0;
  for (const ch of str) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}
const avatar = (p) => `<div class="av" style="background:hsl(${hue(p.id)} 70% 72%)">${esc([...p.name][0] || '?').toUpperCase()}</div>`;

function cardHTML(c, opts = {}) {
  const cls = ['card'];
  if (isRed(c.s)) cls.push('red');
  const rani = c.r === 12 && c.s === 'S';
  if (rani) cls.push('rani');
  if (opts.cls) cls.push(opts.cls);
  const p = pts(c);
  const attrs = opts.id ? ` data-act="card" data-id="${c.id}"` : '';
  return `<div class="${cls.join(' ')}"${attrs} title="${rn(c.r)} of ${SNAME[c.s]}${p ? ` (${p} pts)` : ''}">
    <div class="cr">${rn(c.r)}<span>${SYM[c.s]}</span></div>
    <div class="pip">${rani ? '👑' : SYM[c.s]}</div>
    ${p ? `<div class="pts">${p}</div>` : ''}
    ${rani ? '<div class="rani-tag">Rani</div>' : ''}
  </div>`;
}

function winnerIndex(plays, trump) {
  let best = 0;
  for (let i = 1; i < plays.length; i++) {
    const a = plays[best].card, b = plays[i].card;
    if (b.s === a.s ? b.r > a.r : b.s === trump) best = i;
  }
  return best;
}

const P = (id) => (S && S.players.find((p) => p.id === id)) || { id, name: '?' };
const nm = (id) => (id === S.you ? 'You' : esc(P(id).name));
const inviteLink = () => `${location.origin}/?room=${session.code}`;

// ---------------------------------------------------------------- connection
function saveSession(s) {
  session = s;
  if (s) localStorage.setItem('kkr-session', JSON.stringify(s));
  else localStorage.removeItem('kkr-session');
}

function connect() {
  if (es) es.close();
  S = null;
  render();
  es = new EventSource(`/api/events?code=${encodeURIComponent(session.code)}&token=${encodeURIComponent(session.token)}`);
  es.onopen = () => { online = true; };
  es.onmessage = (ev) => onState(JSON.parse(ev.data));
  es.onerror = async () => {
    online = false;
    render();
    if (es.readyState !== EventSource.CLOSED) return; // browser will retry by itself
    const r = await fetch(`/api/check?code=${encodeURIComponent(session.code)}&token=${encodeURIComponent(session.token)}`).catch(() => null);
    if (r && r.status === 404) {
      saveSession(null);
      toast('That room has closed.', true);
      render();
    } else setTimeout(() => session && connect(), 2000);
  };
}

function onState(st) {
  online = true;
  const wasMyTurn = S && S.actor === S.you;
  S = st;
  if (st.meStatus === 'left') {
    es.close();
    saveSession(null);
    S = null;
    toast('You left the room.');
    return render();
  }
  const myTurn = S.actor === S.you;
  if (myTurn && !wasMyTurn && navigator.vibrate) navigator.vibrate(40);
  document.title = myTurn ? '● Your turn — Kaali ki Rani' : 'Kaali ki Rani';
  if (ui.sel && !S.myHand.some((c) => c.id === ui.sel)) ui.sel = null;
  if (S.phase === 'bidding') seenCards.clear();
  render();
}

// ---------------------------------------------------------------- views
function render() {
  if (!session) $app.innerHTML = homeView();
  else if (!S) $app.innerHTML = `<div class="home"><div class="home-card"><h1 class="logo">Kaali ki Rani</h1><p class="tagline" style="margin-top:20px">${online ? 'Connecting…' : 'Reconnecting…'}</p><button class="btn small ghost" data-act="forget">Back to start</button></div></div>`;
  else $app.innerHTML = S.phase === 'lobby' ? lobbyView() : gameView();
  if (ui.rules) $app.insertAdjacentHTML('beforeend', rulesView());
  const log = document.querySelector('.log');
  if (log) log.scrollTop = log.scrollHeight;
}

function homeView() {
  const code = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
  const name = localStorage.getItem('kkr-name') || '';
  const create = `<button class="btn ${code ? '' : 'primary'} wide" data-act="create">Create a new room</button>`;
  const join = `<div class="join-row">
      <input id="code" class="field" maxlength="4" placeholder="CODE" value="${esc(code)}" autocomplete="off" autocapitalize="characters">
      <button class="btn ${code ? 'primary' : ''}" data-act="join" style="flex:none">Join</button>
    </div>`;
  return `<div class="home"><div class="home-card">
    <h1 class="logo">Kaali ki Rani</h1>
    <div class="logo-hi">काली की रानी</div>
    <div class="hero-cards">${cardHTML({ r: 14, s: 'H' })}${cardHTML({ r: 12, s: 'S' })}${cardHTML({ r: 10, s: 'D' })}</div>
    <p class="tagline">Bid high, call your secret partners, and hunt the Black Queen. Any number of players, each on their own phone.</p>
    <div class="stack">
      <div><label class="lbl" for="nm">Your name</label>
        <input id="nm" class="field" maxlength="18" value="${esc(name)}" placeholder="e.g. Priya" autocomplete="nickname"></div>
      ${code ? join + '<div class="or">or</div>' + create : create + '<div class="or">or join a friend</div>' + join}
    </div>
    <button class="rules-link" data-act="rules">How to play</button>
  </div></div>`;
}

function topbar() {
  return `<div class="topbar">
    <div class="mini-logo">Kaali ki Rani</div>
    <div class="spacer"></div>
    <button class="code-chip" data-act="copy" title="Copy invite link">${esc(S.code)} <small>invite</small></button>
    <button class="btn small ghost" data-act="rules" aria-label="Rules">?</button>
    <button class="btn small ghost" data-act="leave">Leave</button>
  </div>${online ? '' : '<div class="banner">Connection lost — reconnecting…</div>'}`;
}

function lobbyView() {
  const isHost = S.hostId === S.you;
  const active = S.players.filter((p) => p.status === 'active');
  const n = active.length;
  const decks = S.settings.decks || S.auto.decks;
  const partners = S.settings.partners >= 0 ? Math.min(S.settings.partners, Math.max(0, n - 2)) : S.auto.partners;
  const per = n ? Math.floor((52 * decks) / n) : 0;
  const opt = (v, label, cur) => `<option value="${v}" ${String(cur) === String(v) ? 'selected' : ''}>${label}</option>`;
  const dis = isHost ? '' : 'disabled';
  const roundsOpts = [0, 1, 3, 5, 8, 10, 15, 20].map((v) => opt(v, v ? `${v} hands` : 'Unlimited', S.settings.rounds)).join('');
  const deckOpts = opt(0, `Auto (${S.auto.decks})`, S.settings.decks) + [1, 2, 3, 4, 5, 6].map((v) => opt(v, v, S.settings.decks)).join('');
  const partOpts = opt(-1, `Auto (${S.auto.partners})`, S.settings.partners) + Array.from({ length: Math.max(1, n - 1) }, (_, i) => opt(i, i, S.settings.partners)).join('');

  return `${topbar()}
  <div class="room-grid"><div>
    <div class="panel" style="margin-bottom:12px">
      <h3>Invite friends</h3>
      <p class="help" style="margin-bottom:10px">Share this link, or have them open this site and enter code <b>${esc(S.code)}</b>.</p>
      <div class="invite"><div class="link">${esc(inviteLink())}</div>
        <button class="btn small" data-act="copy">Copy</button>
        ${navigator.share ? '<button class="btn small" data-act="share">Share</button>' : ''}</div>
    </div>
    <div class="panel" style="margin-bottom:12px">
      <h3>Players · ${n}</h3>
      <div class="lobby-list">
        ${active.map((p) => `<div class="lobby-item">${avatar(p)}
          <div class="nm">${esc(p.name)}${p.id === S.you ? ' (you)' : ''}${p.id === S.hostId ? ' ★' : ''}${p.online ? '' : '<span class="offline" title="offline"></span>'}</div>
          ${isHost && p.id !== S.you && !p.isBot ? `<button class="btn small ghost" data-act="makeHost" data-id="${p.id}">Make host</button>` : ''}
          ${isHost && p.id !== S.you ? `<button class="btn small danger" data-act="kick" data-id="${p.id}">Remove</button>` : ''}
        </div>`).join('')}
      </div>
      ${isHost ? '<button class="btn small" data-act="addBot">+ Add a bot</button>' : ''}
    </div>
    <div class="panel">
      <h3>Table settings</h3>
      <div class="settings">
        <div><label class="lbl">Game length</label><select class="field" data-setting="rounds" ${dis}>${roundsOpts}</select></div>
        <div><label class="lbl">Decks</label><select class="field" data-setting="decks" ${dis}>${deckOpts}</select></div>
        <div><label class="lbl">Partners called</label><select class="field" data-setting="partners" ${dis}>${partOpts}</select></div>
      </div>
      <p class="help">${n >= 3
        ? `With <b>${n} players</b>: ${decks} deck${decks > 1 ? 's' : ''}, <b>${per} cards</b> each, the bidder calls <b>${partners} partner card${partners === 1 ? '' : 's'}</b>. ${150 * decks} points in play, minimum bid ${75 * decks}.`
        : 'You need at least 3 players. Add bots to try it out alone.'}</p>
      <div style="margin-top:14px">
      ${isHost
        ? `<button class="btn primary wide" data-act="start" ${n < 3 ? 'disabled' : ''}>Deal the first hand</button>`
        : `<div class="banner"><span class="dot"></span>Waiting for ${esc(P(S.hostId).name)} to start…</div>`}
      </div>
    </div>
  </div>
  <div class="side">${sideView()}</div></div>`;
}

function gameView() {
  const h = S.hand;
  const me = P(S.you);
  const inHand = h && h.seats.includes(S.you);
  return `${topbar()}
  ${bannerView(me, inHand)}
  ${factsView()}
  <div class="room-grid"><div>
    ${playersView()}
    ${tableView()}
    ${actionView()}
    ${inHand && ['bidding', 'calling', 'playing'].includes(S.phase) ? handView() : ''}
  </div>
  <div class="side">${sideView()}</div></div>`;
}

function bannerView(me, inHand) {
  const isHost = S.hostId === S.you;
  const a = S.actor;
  let text = '', mine = false;
  if (!inHand && ['bidding', 'calling', 'playing'].includes(S.phase)) text = "You're in! You'll be dealt in at the next hand — watch for now.";
  else if (S.phase === 'bidding') { mine = a === S.you; text = mine ? 'Your turn to bid' : `${nm(a)} is bidding…`; }
  else if (S.phase === 'calling') { mine = a === S.you; text = mine ? 'You won the bid! Pick trump and your partner cards.' : `${nm(a)} is choosing trump and partners…`; }
  else if (S.phase === 'playing') { mine = a === S.you; text = mine ? 'Your turn — play a card' : `${nm(a)}'s turn`; }
  else if (S.phase === 'handEnd') text = isHost ? 'Hand over — deal the next one when everyone is ready.' : `Hand over — waiting for ${esc(P(S.hostId).name)} to deal.`;
  else if (S.phase === 'gameOver') text = 'Game over!';
  const actor = a && P(a);
  const nudge = isHost && actor && a !== S.you && !actor.online
    ? `<button class="btn small" data-act="nudge" style="margin-left:auto">Auto-play for ${esc(actor.name)}</button>` : '';
  return `<div class="banner ${mine ? 'me' : ''}"><span class="dot"></span><span>${text}</span>${nudge}</div>`;
}

function factsView() {
  const h = S.hand;
  if (!h) return '';
  const f = [];
  f.push(`<div class="fact"><span class="k">Hand</span><b>${S.handNo}${S.settings.rounds ? ` / ${S.settings.rounds}` : ''}</b></div>`);
  if (h.bidder) f.push(`<div class="fact"><span class="k">Bid</span><b>${h.bid}</b> by ${nm(h.bidder)}</div>`);
  if (h.trump) f.push(`<div class="fact"><span class="k">Trump</span><b>${suitHTML(h.trump)} ${SNAME[h.trump]}</b></div>`);
  if (h.trump && h.calls.length) {
    f.push(`<div class="fact"><span class="k">Partner cards</span>${h.calls.map((c) =>
      `<span class="call-pill ${c.claimedBy ? 'claimed' : ''}">${labelHTML(c)} ${c.claimedBy ? (c.claimedBy === h.bidder ? '(own)' : '🤝 ' + nm(c.claimedBy)) : '?'}</span>`).join('')}</div>`);
    const mineCalled = S.myHand.filter((c) => h.calls.some((k) => !k.claimedBy && k.r === c.r && k.s === c.s));
    if (S.you !== h.bidder && mineCalled.length && S.phase === 'playing')
      f.push(`<div class="fact" style="border-color:rgba(79,191,127,.6)">🤫 ${h.decks > 1 ? 'You hold' : "You're a secret partner — you hold"} ${mineCalled.map(labelHTML).join(', ')}${h.decks > 1 ? ' — play it first to become a partner' : ''}</div>`);
  } else if (h.trump) f.push(`<div class="fact">Bidder plays alone</div>`);
  if (S.phase === 'playing') f.push(`<div class="fact"><span class="k">Trick</span><b>${Math.min(h.trickNo + 1, h.perPlayer)} / ${h.perPlayer}</b></div>`);
  return `<div class="facts">${f.join('')}</div>`;
}

function playersView() {
  const h = S.hand;
  const order = h ? [...h.seats, ...S.players.filter((p) => !h.seats.includes(p.id) && p.status === 'active').map((p) => p.id)] : S.players.map((p) => p.id);
  const partners = h ? h.calls.map((c) => c.claimedBy).filter((id) => id && id !== h.bidder) : [];
  const team = S.result ? S.result.team : [];
  return `<div class="players">${order.map((id) => {
    const p = P(id);
    const inHand = h && h.seats.includes(id);
    const b = [];
    if (h && h.dealer === id) b.push('<span class="bdg">D</span>');
    if (h && h.bidder === id) b.push('<span class="bdg gold">BID</span>');
    if (partners.includes(id)) b.push('<span class="bdg green">🤝</span>');
    if (p.status === 'left') b.push('<span class="bdg">left</span>');
    let sub = '';
    if (!inHand) sub = 'joins next hand';
    else if (S.phase === 'bidding') {
      const last = [...h.bidHistory].reverse().find((x) => x.pid === id);
      sub = last ? (last.amount ? `bid ${last.amount}` : 'passed') : `${p.cards} cards`;
    } else sub = `${p.cards} cards · ${p.captured} pts`;
    const cls = ['pl'];
    if (S.actor === id) cls.push('turn');
    if (id === S.you) cls.push('me');
    if (!inHand || p.status === 'left') cls.push('out');
    if (['handEnd', 'gameOver'].includes(S.phase) && team.includes(id)) cls.push('team-win');
    return `<div class="${cls.join(' ')}">${avatar(p)}
      <div class="who"><div class="nm">${esc(p.name)}${id === S.you ? ' (you)' : ''}${id === S.hostId ? ' ★' : ''}${p.online ? '' : '<span class="offline" title="offline"></span>'}</div>
      <div class="sub">${sub}</div></div>
      <div class="sc ${p.score < 0 ? 'neg' : ''}">${p.score}</div>
      ${b.length ? `<div class="badges">${b.join('')}</div>` : ''}</div>`;
  }).join('')}</div>`;
}

const seenCards = new Set(); // trick cards already animated in
function trickHTML(plays, trump, winIdx, faded) {
  return `<div class="trick ${faded ? 'faded' : ''}">${plays.map((x, i) => {
    const fresh = !seenCards.has(x.card.id);
    seenCards.add(x.card.id);
    return `<div class="tcard ${i === winIdx ? 'win' : ''} ${fresh ? 'fresh' : ''}">${cardHTML(x.card)}<div class="tn">${nm(x.pid)}</div></div>`;
  }).join('')}</div>`;
}

function tableView() {
  const h = S.hand;
  let inner = '';
  if (S.phase === 'bidding') {
    const b = h.bidding;
    inner = `<div class="table-empty" style="padding:24px 0">
      <div style="font-size:13px;text-transform:uppercase;letter-spacing:.1em">Highest bid</div>
      <div style="font-size:40px;font-weight:700;color:#fff">${b.highBid || '—'}</div>
      <div>${b.highBidder ? nm(b.highBidder) : `Minimum ${h.minBid} · max ${h.maxBid}`}</div>
      ${h.bidHistory.length ? `<div class="bid-log" style="justify-content:center;margin-top:12px">${h.bidHistory.map((x) => `<span><b>${nm(x.pid)}</b> ${x.amount ?? 'pass'}</span>`).join('')}</div>` : ''}
    </div>`;
  } else if (S.phase === 'calling') {
    inner = `<div class="table-empty">${nm(h.bidder)} won the bid at <b style="color:#fff">${h.bid}</b>.<br>Waiting for trump and partner cards…</div>`;
  } else if (h.trick.length) {
    const wi = winnerIndex(h.trick, h.trump);
    const led = h.trick[0].card.s;
    inner = trickHTML(h.trick, h.trump, wi) +
      `<div class="table-note">Led ${suitHTML(led)} · ${nm(h.trick[wi].pid)} ${h.trick[wi].pid === S.you ? 'are' : 'is'} winning · ${h.trick.reduce((s, x) => s + pts(x.card), 0)} pts on the table</div>`;
  } else if (h.lastTrick) {
    const lt = h.lastTrick;
    inner = trickHTML(lt.plays, h.trump, lt.plays.findIndex((x) => x.pid === lt.winner), S.phase === 'playing') +
      `<div class="table-note">${nm(lt.winner)} took trick ${lt.no}${lt.points ? ` (+${lt.points} pts)` : ''}${S.phase === 'playing' ? ` · ${nm(lt.winner)} lead${lt.winner === S.you ? '' : 's'} next` : ''}</div>`;
  } else {
    inner = `<div class="table-empty">${nm(h.bidder)} lead${h.bidder === S.you ? '' : 's'} the first trick</div>`;
  }
  return `<div class="table">${inner}</div>`;
}

function actionView() {
  const h = S.hand;
  const isHost = S.hostId === S.you;
  if (S.phase === 'bidding' && S.actor === S.you) {
    const b = h.bidding;
    const min = b.highBid ? b.highBid + h.step : h.minBid;
    const key = `${S.handNo}:${h.bidHistory.length}:${h.minBid}`;
    if (ui.bidKey !== key) { ui.bidKey = key; ui.bidVal = min; }
    ui.bidVal = Math.max(min, Math.min(h.maxBid, ui.bidVal));
    const mine = S.myHand.reduce((s, c) => s + pts(c), 0);
    const quick = [min, min + 10, min + 20, min + 30].filter((v, i, a) => v <= h.maxBid && a.indexOf(v) === i);
    return `<div class="panel action"><div class="bid-box">
      <div class="bid-now"><div><div class="help">${b.highBid ? `To beat ${nm(b.highBidder)}'s ${b.highBid}` : `No bids yet — minimum ${h.minBid}`}</div></div>
        <div class="help">Your hand has <b>${mine}</b> of ${h.totalPoints} points</div></div>
      <div class="stepper"><button class="btn" data-act="bidStep" data-d="-${h.step}">−</button><div class="val">${ui.bidVal}</div><button class="btn" data-act="bidStep" data-d="${h.step}">+</button></div>
      <div class="quick">${quick.map((v) => `<button class="btn small ${v === ui.bidVal ? 'primary' : ''}" data-act="bidSet" data-v="${v}">${v}</button>`).join('')}</div>
      <div class="row"><button class="btn" data-act="pass">Pass</button><button class="btn primary" data-act="bid">Bid ${ui.bidVal}</button></div>
      <p class="help">Passing is final for this hand.</p>
    </div></div>`;
  }
  if (S.phase === 'calling' && S.actor === S.you) return declareView();
  if (S.phase === 'handEnd') return resultView(isHost);
  if (S.phase === 'gameOver') return gameOverView(isHost);
  return '';
}

function declareView() {
  const h = S.hand;
  const key = `${S.handNo}:${h.bid}`;
  if (ui.declKey !== key) {
    ui.declKey = key;
    ui.trump = S.suggestion ? S.suggestion.trump : null;
    ui.calls = S.suggestion ? S.suggestion.calls.map((c) => ({ ...c })) : [];
  }
  const count = (s) => S.myHand.filter((c) => c.s === s).length;
  const held = (r, s) => S.myHand.some((c) => c.r === r && c.s === s);
  const removedCount = (r, s) => h.removed.filter((l) => l === rn(r) + SYM[s]).length;
  const picked = (r, s) => ui.calls.some((c) => c.r === r && c.s === s);
  const ready = ui.trump && ui.calls.length === h.partners;
  return `<div class="panel action"><div class="bid-box">
    <div><label class="lbl">1 · Trump suit</label>
      <div class="suits">${SUITS.map((s) => `<button class="suit-btn ${isRed(s) ? 'red' : ''} ${ui.trump === s ? 'on' : ''}" data-act="trump" data-s="${s}">${SYM[s]}<small>${count(s)} in hand</small></button>`).join('')}</div></div>
    ${h.partners ? `<div><label class="lbl">2 · Call ${h.partners} partner card${h.partners > 1 ? 's' : ''} (${ui.calls.length}/${h.partners})</label>
      <p class="help" style="margin-bottom:8px">Whoever plays a called card first becomes your <b>secret partner</b>. Calling a card you hold yourself (dotted) means one partner fewer.</p>
      <div class="pick-grid">${SUITS.map((s) => `<div class="pick-row"><span class="ps">${suitHTML(s)}</span>${[14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2].map((r) =>
        `<button class="pick ${picked(r, s) ? 'on' : ''} ${held(r, s) ? 'held' : ''}" data-act="pick" data-r="${r}" data-s="${s}" ${removedCount(r, s) >= h.decks ? 'disabled' : ''}>${rn(r)}</button>`).join('')}</div>`).join('')}</div></div>`
      : '<p class="help">With this many players you play alone — no partners.</p>'}
    <button class="btn primary wide" data-act="declare" ${ready ? '' : 'disabled'}>Declare${ui.trump ? ` ${SYM[ui.trump]} trump` : ''}${ui.calls.length ? ` · call ${ui.calls.map((c) => rn(c.r) + SYM[c.s]).join(', ')}` : ''}</button>
  </div></div>`;
}

function resultView(isHost) {
  const r = S.result;
  if (!r) return '';
  const h = S.hand;
  const lastRound = S.settings.rounds && S.handNo >= S.settings.rounds;
  const rows = h.seats.map((id) => ({ id, cap: r.captured[id] || 0, d: r.deltas[id] || 0 }))
    .sort((a, b) => (r.team.includes(b.id) - r.team.includes(a.id)) || b.cap - a.cap);
  return `<div class="panel action result">
    <div class="verdict ${r.made ? 'made' : 'fail'}">${r.made ? 'Bid made!' : 'Bid failed'}</div>
    <div class="help">${r.team.map(nm).join(' + ')} took <b>${r.teamPoints}</b> of ${r.total} points against a bid of <b>${r.bid}</b></div>
    <table><tr><th>Player</th><th class="num">Points taken</th><th class="num">This hand</th><th class="num">Total</th></tr>
    ${rows.map((x) => `<tr><td>${nm(x.id)}${r.team.includes(x.id) ? (x.id === r.bidder ? ' <span class="bdg gold">BID</span>' : ' <span class="bdg green">🤝</span>') : ''}</td>
      <td class="num">${x.cap}</td><td class="num ${x.d > 0 ? 'plus' : x.d < 0 ? 'minus' : ''}">${x.d > 0 ? '+' : ''}${x.d || '—'}</td><td class="num">${P(x.id).score}</td></tr>`).join('')}
    </table>
    ${isHost ? `<div class="row"><button class="btn" data-act="endGame">End game</button><button class="btn primary" data-act="next">${lastRound ? 'Final results' : 'Deal next hand'}</button></div>` : ''}
  </div>`;
}

function gameOverView(isHost) {
  const ranked = S.players.filter((p) => p.status === 'active' || p.score).sort((a, b) => b.score - a.score);
  const top = ranked.slice(0, 3);
  const podOrder = [top[1], top[0], top[2]].filter(Boolean);
  const heights = { 0: 110, 1: 80, 2: 60 };
  return `<div class="panel action result">
    <div class="verdict made">🏆 ${esc(ranked[0] ? ranked[0].name : '')} wins!</div>
    <div class="podium">${podOrder.map((p) => {
      const i = top.indexOf(p);
      return `<div class="pod"><div class="pn">${esc(p.name)}</div><div class="bar" style="height:${heights[i]}px">${p.score}</div></div>`;
    }).join('')}</div>
    <table><tr><th>#</th><th>Player</th><th class="num">Score</th></tr>
      ${ranked.map((p, i) => `<tr><td>${i + 1}</td><td>${nm(p.id)}</td><td class="num">${p.score}</td></tr>`).join('')}</table>
    ${isHost ? '<button class="btn primary wide" data-act="newGame">Play again</button>' : `<p class="help">Waiting for ${esc(P(S.hostId).name)} to start a new game…</p>`}
  </div>`;
}

function handView() {
  const h = S.hand;
  const hand = S.myHand;
  const myTurn = S.phase === 'playing' && S.actor === S.you;
  let legal = null;
  if (myTurn && h.trick.length) {
    const led = h.trick[0].card.s;
    if (hand.some((c) => c.s === led)) legal = new Set(hand.filter((c) => c.s === led).map((c) => c.id));
  }
  const cw = window.innerWidth <= 520 ? 54 : 62;
  const width = Math.min(window.innerWidth, 1100) - (window.innerWidth >= 900 ? 340 : 36);
  const step = hand.length > 1 ? Math.min(cw + 6, (width - cw) / (hand.length - 1)) : cw;
  const ov = Math.round(step - cw);
  const selCard = hand.find((c) => c.id === ui.sel);
  const hint = myTurn
    ? (selCard ? `Tap <b>${labelHTML(selCard)}</b> again to play it` : legal ? `Follow ${suitHTML(h.trick[0].card.s)} — tap a card to pick it` : 'Tap a card to pick it, tap again to play')
    : '';
  return `<div class="hand-wrap">
    <div class="hand-title"><span>Your hand · ${hand.length} cards</span><span>${hand.reduce((s, c) => s + pts(c), 0)} pts</span></div>
    <div class="hand ${myTurn ? 'myturn' : ''}" style="--ov:${ov}px">${hand.map((c) =>
      cardHTML(c, { id: true, cls: [c.id === ui.sel && myTurn ? 'sel' : '', myTurn && legal && !legal.has(c.id) ? 'dim' : ''].join(' ') })).join('')}</div>
    <div class="play-hint">${hint}</div>
  </div>`;
}

function sideView() {
  const ranked = [...S.players].filter((p) => p.status === 'active' || p.score || (S.hand && S.hand.seats.includes(p.id))).sort((a, b) => b.score - a.score);
  let body = '';
  if (ui.tab === 'scores') {
    body = ranked.map((p, i) => `<div class="score-row"><span class="rk">${i + 1}</span>${avatar(p)}<span class="nm">${nm(p.id)}</span><b class="${p.score < 0 ? 'minus' : ''}">${p.score}</b></div>`).join('') || '<p class="help">No players yet.</p>';
  } else if (ui.tab === 'hands') {
    body = S.history.length ? [...S.history].reverse().map((x) =>
      `<div class="hist">Hand ${x.handNo}: <b>${esc(x.bidder)}</b> bid <b>${x.bid}</b> ${suitHTML(x.trump)} with ${x.team.length > 1 ? esc(x.team.slice(1).join(', ')) : 'no partner'} — ${x.made ? `<span class="plus">made ${x.teamPoints}</span>` : `<span class="minus">got ${x.teamPoints}</span>`}</div>`).join('')
      : '<p class="help">No hands played yet.</p>';
  } else {
    body = `<div class="log">${S.log.map((l) => `<div>${esc(l.text)}</div>`).join('')}</div>`;
  }
  return `<div class="panel">
    <div class="tabs">${[['scores', 'Scores'], ['hands', 'Hands'], ['log', 'Log']].map(([k, l]) => `<button class="${ui.tab === k ? 'on' : ''}" data-act="tab" data-t="${k}">${l}</button>`).join('')}</div>
    ${body}
  </div>`;
}

function rulesView() {
  return `<div class="modal-bg" data-act="closeRules"><div class="modal" data-stop>
    <h2>How to play Kaali ki Rani</h2>
    <p>A trick-taking game of bidding and secret partners, after the classic <i>Black Queen</i>.</p>
    <h4>Cards & points</h4>
    <ul><li>Cards rank A K Q J 10 9 … 2.</li>
      <li><b>Q♠ (the Rani) = 30</b>, each <b>Ace = 15</b>, each <b>10 = 10</b>, each <b>5 = 5</b> — 150 points per deck.</li>
      <li>Big tables shuffle extra decks together (1 deck per 7 players by default). The lowest cards are removed so everyone gets the same number.</li></ul>
    <h4>Bidding</h4>
    <ul><li>Starting left of the dealer, bid how many points you think you and your partners will capture. Minimum is half the points in play; bids go up in 5s.</li>
      <li>Passing is final. If everyone passes, the cards are reshuffled.</li></ul>
    <h4>Trump & partners</h4>
    <ul><li>The high bidder picks trump and calls one or more cards (e.g. "A♥"). Whoever holds a called card is their <b>secret partner</b> — nobody knows until it's played.</li>
      <li>With 2+ decks, whoever plays the called card <i>first</i> becomes the partner.</li></ul>
    <h4>Playing</h4>
    <ul><li>The bidder leads. Follow suit if you can; otherwise play anything.</li>
      <li>Highest trump wins the trick, otherwise the highest card of the suit led. Identical cards: the first one played wins.</li></ul>
    <h4>Scoring</h4>
    <ul><li>If the bidder + partners capture at least the bid, each of them scores <b>+bid</b>. Otherwise each scores <b>−bid</b>. Everyone else scores 0.</li>
      <li>Highest total when the host ends the game wins.</li></ul>
    <button class="btn primary wide" style="margin-top:16px" data-act="closeRules">Got it</button>
  </div></div>`;
}

// ---------------------------------------------------------------- events
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  if (el.dataset.act === 'closeRules' && e.target.closest('[data-stop]') && !e.target.closest('button')) return;
  const d = el.dataset;
  switch (d.act) {
    case 'create': case 'join': {
      const name = document.getElementById('nm').value.trim();
      if (!name) { toast('Enter your name first.', true); document.getElementById('nm').focus(); return; }
      localStorage.setItem('kkr-name', name);
      const code = d.act === 'join' ? document.getElementById('code').value.trim().toUpperCase() : '';
      if (d.act === 'join' && code.length !== 4) { toast('Enter the 4-letter room code.', true); return; }
      if (ui.busy) return;
      ui.busy = true;
      try {
        const r = await post(`/api/${d.act}`, { name, code });
        saveSession({ code: r.code, token: r.token });
        history.replaceState(null, '', `/?room=${r.code}`);
        connect();
      } catch (err) { toast(err.message, true); }
      ui.busy = false;
      return;
    }
    case 'forget': if (es) es.close(); saveSession(null); render(); return;
    case 'rules': ui.rules = true; render(); return;
    case 'closeRules': ui.rules = false; render(); return;
    case 'tab': ui.tab = d.t; render(); return;
    case 'copy':
      try { await navigator.clipboard.writeText(inviteLink()); toast('Invite link copied!'); }
      catch { prompt('Copy this invite link:', inviteLink()); }
      return;
    case 'share':
      navigator.share({ title: 'Kaali ki Rani', text: `Join my Kaali ki Rani table — room ${session.code}`, url: inviteLink() }).catch(() => {});
      return;
    case 'leave':
      if (!confirm('Leave this room? Your score stays, but you would rejoin as a new player.')) return;
      await act('leave');
      if (es) es.close();
      saveSession(null); S = null; render();
      return;
    case 'kick':
      if (confirm(`Remove ${P(d.id).name}?`)) act('kick', { target: d.id });
      return;
    case 'makeHost': act('makeHost', { target: d.id }); return;
    case 'addBot': case 'start': case 'next': case 'newGame': case 'nudge': case 'pass': act(d.act); return;
    case 'endGame': if (confirm('End the game now and show final scores?')) act('endGame'); return;
    case 'bidStep': ui.bidVal += parseInt(d.d, 10); render(); return;
    case 'bidSet': ui.bidVal = parseInt(d.v, 10); render(); return;
    case 'bid': act('bid', { amount: ui.bidVal }); return;
    case 'trump': ui.trump = d.s; render(); return;
    case 'pick': {
      const r = parseInt(d.r, 10), s = d.s;
      const i = ui.calls.findIndex((c) => c.r === r && c.s === s);
      if (i >= 0) ui.calls.splice(i, 1);
      else {
        if (ui.calls.length >= S.hand.partners) ui.calls.shift();
        ui.calls.push({ r, s });
      }
      render();
      return;
    }
    case 'declare': act('declare', { trump: ui.trump, calls: ui.calls }); return;
    case 'card': {
      if (!(S.phase === 'playing' && S.actor === S.you)) return;
      if (el.classList.contains('dim')) { toast(`You have to follow ${SNAME[S.hand.trick[0].card.s].toLowerCase()}.`, true); return; }
      if (ui.sel === d.id) { ui.sel = null; act('play', { cardId: d.id }); }
      else { ui.sel = d.id; render(); }
      return;
    }
  }
});

document.addEventListener('change', (e) => {
  const k = e.target.dataset && e.target.dataset.setting;
  if (k) act('settings', { [k]: e.target.value });
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !session) {
    const code = document.getElementById('code');
    document.querySelector(`[data-act="${code && code.value.trim() ? 'join' : 'create'}"]`)?.click();
  }
  if (e.key === 'Escape' && ui.rules) { ui.rules = false; render(); }
});

let resizeT;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(render, 120); });

if (session) connect(); else render();
