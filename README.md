# Kaali ki Rani · काली की रानी

A multiplayer take on the trick-taking card game **Black Queen**. Any number of players, each on their own phone or laptop. One person creates a room and everyone else joins with a 4-letter code or an invite link.

**Play now: https://kaali-ki-rani.onrender.com** (free hosting, so the first visit after a quiet spell takes about a minute to wake up).

No install step: it's plain Node.js (18+) with zero dependencies.

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/AyushSehgal/kaali-ki-rani)

## Run it

```bash
npm start
```

This prints two addresses:

- `http://localhost:3000` opens the game on this computer.
- `http://192.168.x.x:3000` is for friends on **the same Wi-Fi**. They open it on their phones.

### Playing with friends who aren't on your Wi-Fi

Use either of these:

1. **A quick tunnel** from your computer (good for a one-off game night). Leave `npm start` running, then in another terminal run:
   ```bash
   npx localtunnel --port 3000
   ```
   or, if you have Cloudflare's `cloudflared`:
   ```bash
   cloudflared tunnel --url http://localhost:3000
   ```
   Send friends the `https://…` URL it prints.
2. **Deploy it** to any Node host (Render, Railway, Fly.io…). Push this folder to GitHub, create a "Web Service", and set the start command to `npm start`. The server reads the `PORT` environment variable. Use a single instance: rooms live in memory, so a restart ends any games in progress.

## How a game goes

1. The host creates a room and shares the link. Others join. Can't get 3 people together? The host can **add bots**.
2. Host settings: game length (unlimited or N hands), number of decks, number of partner cards. The defaults scale with the table size.
3. Bid → the winner picks trump and calls partner cards → play 8-ish tricks → score → host deals the next hand.

Players who join mid-game are dealt in at the next hand. A player who refreshes or loses signal rejoins automatically. If someone wanders off on their turn, the host gets an **Auto-play** button. If someone leaves mid-hand, a bot finishes their cards.

## Rules used

- **Ranking:** A K Q J 10 … 2.
- **Points:** Q♠ (the *Rani*) = 30, each Ace = 15, each 10 = 10, each 5 = 5. That's 150 per deck.
- **Decks:** 1 deck per 7 players by default (host can change it). The lowest non-scoring cards (2♣, 2♦, 2♥, 2♠, 3♣ …) are removed so the cards deal out evenly. With one deck this matches the classic table: 6 players drop all four 2s, 5 players drop 2♣ 2♦, and so on.
- **Bidding:** starts left of the dealer and goes clockwise. The minimum is half the points in play (75 with one deck), bids go up in 5s, and a pass is final. If everyone passes, the same dealer redeals.
- **Partners:** the high bidder names trump and calls `floor(players / 2) − 1` cards (3p: 0, 4–5p: 1, 6–7p: 2, 8–9p: 3, …). Whoever holds a called card is a secret partner, revealed when they play it. With several decks, whoever plays the called card **first** is the partner. Calling your own card is allowed, but it means one partner fewer.
- **Play:** the bidder leads. You must follow suit if you can. The highest trump wins, otherwise the highest card of the suit led. Between identical cards, the first one played wins.
- **Scoring:** if the bidder and partners capture at least the bid, each of them scores **+bid**. If not, each scores **−bid**. Everyone else scores 0.

## Files

| File | What it is |
| --- | --- |
| `game.js` | Rules engine: dealing, bidding, tricks, scoring, bots, and what each player is allowed to see |
| `server.js` | HTTP server: rooms, live updates (Server-Sent Events), actions |
| `public/` | The browser client (`index.html`, `app.js`, `style.css`) |
| `test/simulate.js` | `npm test` plays 1,400 bot hands at 3–40 players and checks every rule |
