// A worked example for write-game.mjs, from a real run: the five-letter word puzzle on the phone at
// fka.dev (HTML laid over a three.js scene). The scene is WebGL, so `ibgamer probe` suggests reading
// pixels; the puzzle itself is plain DOM, so a `custom` read of the DOM is exact and tiny.
//
//   node ../scripts/write-game.mjs example-word-puzzle.mjs /tmp/fka-wordle
//   ibgamer library import /tmp/fka-wordle
//   ibgamer play fka-wordle --engine rules --verbose
//
// Read it for the patterns, not the selectors: the page it plays may have changed since.

export default {
  game: {
    id: 'fka-wordle',
    name: 'fka.dev word puzzle',
    url: 'https://fka.dev/#/wordle',
    // The game's own instructions, as a player is told them. No strategy.
    goal: 'A word puzzle in Turkish. Type a five-letter word with the keyboard and press Enter to submit it; ' +
      'Backspace deletes a letter. After each guess every letter is marked: in the right place, in the word but ' +
      'elsewhere, or not in the word. Find the word within six guesses.',
    perception: {
      adapter: 'custom',
      // Runs in the page after every step. Small, plain JSON, and it never throws.
      read: () => {
        try {
          const s = document.querySelector('.duo-screen');
          if (!s || s.hidden) return { open: false };
          const msg = s.querySelector('.puzzle-message');
          const tiles = row => [...row.children];
          const draft = s.querySelector('.puzzle-board > .puzzle-draft');
          const text = msg ? msg.textContent : '';
          return {
            open: true,
            help: !s.querySelector('.puzzle-help').hidden,
            demo: text.indexOf('Örnek') === 0,
            attempts: [...s.querySelectorAll('.puzzle-board > .puzzle-guess')].map(row => ({
              word: tiles(row).map(b => b.textContent || ' ').join(''),
              marks: tiles(row).map(b => b.dataset.mark || ''),
            })),
            draft: draft ? tiles(draft).map(b => b.textContent).join('') : '',
            status: msg ? (msg.dataset.state || '') : '',
          };
        } catch (e) {
          return { open: false, error: String(e).slice(0, 160) };
        }
      },
      format: "{open: false} until the puzzle shows. Then {open: true, help (the how-to-play panel covers the board), " +
        "demo (the page is typing its example guess: any key ends it), attempts: [{word, marks: ['exact'|'other'|'absent' x5]}], " +
        "draft (the letters typed so far), status: 'playing'|'short'|'won'|'lost' ('short': the last Enter was refused)}.",
    },
    viewport: { width: 1280, height: 720 },
    bootMs: 4000,
    // Nothing to press: the address opens the puzzle. The page loads its 3D scene, then flies the camera to the phone.
    start: [{ waitMs: 2000, advanceMs: 3000 }],
    score: {
      // Read for measuring only. `over` ends the game; the score says how well it went.
      expression: () => {
        try {
          const s = document.querySelector('.duo-screen');
          const msg = s && !s.hidden ? s.querySelector('.puzzle-message') : null;
          const status = msg ? msg.dataset.state : '';
          const guesses = s ? s.querySelectorAll('.puzzle-board > .puzzle-guess').length : 0;
          return { over: status === 'won' || status === 'lost', score: status === 'won' ? 7 - guesses : 0 };
        } catch (e) {
          return { over: false, score: 0 };
        }
      },
      label: 'points (7 minus the guesses used; 0 = not solved)',
      max: 6,
    },
    budgets: { gameSeconds: 30, episodes: 1 },
    trainSeeds: [101, 202, 303],
    tags: ['word', 'dom'],
  },

  profile: {
    // raw → a small state of FEATURES. `memory` is this game's own object, kept between frames.
    extract(raw, memory) {
      var st = { screen: 'closed', guesses: [], draft: '', left: 6, beat: 0, refused: false };
      if (!raw || !raw.open) { memory.sig = null; memory.idle = 0; return st; }
      var code = { exact: 'e', other: 'o', absent: 'a' };
      var i, j, m;
      if (!raw.demo) {
        for (i = 0; i < (raw.attempts || []).length; i++) {
          m = '';
          for (j = 0; j < raw.attempts[i].marks.length; j++) m += code[raw.attempts[i].marks[j]] || '?';
          st.guesses.push(raw.attempts[i].word + ':' + m);
        }
        st.draft = raw.draft || '';
      }
      st.left = 6 - st.guesses.length;
      st.refused = raw.status === 'short';
      st.screen = raw.help ? 'help' : raw.status === 'won' ? 'won' : raw.status === 'lost' ? 'lost' : raw.demo ? 'demo' : 'playing';
      // beat: 0 on the frame something changed and every second frame after it, else 1. A key is pressed on 1
      // and let go on 0: a key chosen twice in a row stays HELD, so without the gap a double letter is typed once.
      var sig = st.screen + '|' + st.guesses.join(',') + '|' + st.draft;
      memory.idle = sig === memory.sig ? (memory.idle || 0) + 1 : 0;
      memory.sig = sig;
      st.beat = memory.idle % 2;
      return st;
    },

    // The rules as code: state → an action id. No memory: what a rule needs from earlier frames is a state field.
    teach(state) {
      if (!state || state.screen === 'closed' || state.screen === 'help' || state.screen === 'won' || state.screen === 'lost') return 'wait';
      if (state.beat === 0) return 'wait';
      var WORDS = ['KALEM', 'SABUN', 'DUVAR', 'ROMAN', 'HAYAL', 'BAHAR', 'SABAH', 'TAVUK', 'ELMAS', 'MASAL', 'KADER', 'SALON', 'HAVUZ',
        'TABAK', 'YATAK', 'KAVUN', 'SOKAK', 'BALON', 'MEKAN', 'ZAMAN', 'HAYAT', 'TARAK', 'BAYAT', 'KANAT', 'SANAT', 'HASAT'];
      function marks(guess, answer) {
        var left = answer.split(''), out = [], i, k;
        for (i = 0; i < 5; i++) { if (guess[i] === left[i]) { out[i] = 'e'; left[i] = null; } else out[i] = 'a'; }
        for (i = 0; i < 5; i++) { if (out[i] === 'e') continue; k = left.indexOf(guess[i]); if (k >= 0) { left[k] = null; out[i] = 'o'; } }
        return out.join('');
      }
      var tried = {}, pairs = [], i, j, p, target = null;
      for (i = 0; i < state.guesses.length; i++) { p = state.guesses[i].split(':'); pairs.push(p); tried[p[0]] = true; }
      // The first word that fits every mark so far.
      for (i = 0; i < WORDS.length && !target; i++) {
        if (tried[WORDS[i]]) continue;
        for (j = 0; j < pairs.length; j++) if (marks(pairs[j][0], WORDS[i]) !== pairs[j][1]) break;
        if (j === pairs.length) target = WORDS[i];
      }
      for (i = 0; i < WORDS.length && !target; i++) if (!tried[WORDS[i]]) target = WORDS[i];
      if (!target) return 'wait';
      var d = state.draft;
      if (target.indexOf(d) !== 0) return 'backspace';
      if (d.length === 5) return 'enter';
      return 'key-' + target[d.length].toLowerCase();
    },

    // Ids like "key-a", never "A": a state value equal to an action id (draft "A") is removed as advice.
    actions: [
      { id: 'wait', description: 'Press nothing: lets go of the key held', keys: [] },
      { id: 'enter', description: 'Enter: submit the five letters typed', keys: ['Enter'] },
      { id: 'backspace', description: 'Backspace: delete the last letter typed', keys: ['Backspace'] },
      ...[...'ABCDEFGHIJKLMNOPRSTUVYZ'].map(l => ({ id: 'key-' + l.toLowerCase(), description: 'Type the letter ' + l, keys: [l] })),
    ],
    instructions: 'Solve the word puzzle. State fields: screen (closed | help | demo | playing | won | lost), guesses (each ' +
      '"WORD:marks", a mark per letter: e = right place, o = in the word elsewhere, a = absent), draft (the letters typed), ' +
      'left (guesses left), beat (1 = press a key now, 0 = let go), refused (the last Enter was refused). On beat 0 choose ' +
      'wait. On beat 1: pick a word that fits every guess so far and type its next letter; with five letters typed choose ' +
      'enter; when the draft is not the start of that word choose backspace.',
    tickMs: 48,
  },
};
