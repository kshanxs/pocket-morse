# Pocket LED · Morse Code Trainer

A single-page "pocket hardware" Morse code trainer: a glowing 26-letter binary
tree rendered as a micro-LED PCB, a spring-physics agent face, a Web Audio CW
sidetone, and keyer / encode / quiz modes.

No build step, no dependencies — just open it through any static file server
(ES modules don't run from `file://` in most browsers).

## Run

```bash
cd "morse code"
python3 -m http.server 8080
# then open http://localhost:8080
```

…or `npx serve .`, or VS Code "Live Server".

## Structure

```
index.html            markup + SVG defs (hex LED mask, bloom filters)
styles/main.css       design tokens (dark + light theme), device deck,
                      keyer, toolbar, responsive + reduced-motion rules
js/tree-data.js       the 26 letters as a tree (data only), palettes, lookups
js/layout.js          where each letter sits: one grid, one direction rule,
                      wide board (tablet/desktop) and tall board (phones)
js/spring.js          damped-spring physics helper
js/pcb.js             draws the board from a layout; taps go to the nearest letter
js/tree-hl.js         path highlighting, next-letter preview, commit shimmer
js/audio.js           click-free Web Audio CW sidetone, chimes, iOS unlock
js/agent.js           the micro-LED agent face (squash & stretch states)
js/fx.js              particle burst on successful decode
js/main.js            app state, keyer logic, encode + quiz modes,
                      toolbar controls, the single rAF physics loop
```

## Controls

| Input | Action |
|---|---|
| Hold `Space` / thumb KEY button | key a letter (short = dot, long = dash) |
| `J` / `→` or dot paddle | dot |
| `K` / `←` or dash paddle | dash |
| `Backspace` | delete last decoded letter |
| Tap any LED letter on the board | inspect: plays + lights that letter's path |

Modes (bottom toolbar): **Keyer** (free practice), **Encode** (type a message,
play it as CW with live tree lighting, copy its Morse pattern), **Quiz**
(identify letters blind or with hint, streak/accuracy tracking, difficulty
focus filters).

WPM slider scales every timing: keying dash threshold, letter auto-commit
gap, and all playback speeds.

## Notable fixes vs. the original single-file build

- **Sound**: audio context unlocked on first user gesture (`touchstart`,
  `pointerdown`, `keydown`), retried on `visibilitychange` — fixes silent
  audio on iOS/Safari and Android/Chrome. `stopTone()` no longer reads a
  possibly-null gain before scheduling its release ramp (no release click).
- **Architecture**: split into 9 source files; zero duplicated state;
  the rAF physics loop steps node + trace + agent springs in one clamped
  frame.
- **UI/UX**: dark + light page themes (the device deck stays matte black),
  quiz best-streak + difficulty filters, copy-Morse button, animated symbol
  chips, success particle burst, accessible quiz badge (`aria-live`
  readout), `prefers-reduced-motion` support, refined small-screen layout.

## The board

One rule holds for every letter. On the dash side (first symbol a dash),
a dash goes left and a dot goes down. On the dot side, a dot goes right
and a dash goes down. All 26 letters sit on one grid with no crossing lines.
A few lines span more than one cell (T→M, E→A, I→U, N→D) because they
have to clear the branch below.

- **Phones (≤ 560px wide)** get a tall board: the same tree turned on its
  side (dashes up, dots down from the antenna, depth to the right). It
  shrinks to keep KEY above the toolbar, but never below 72% size.
- **While keying**, the two letters the next dot or dash would reach glow
  faintly, and the readout shows them (e.g. `·I —A`). While KEY is held,
  the letter you would get right now glows brighter. It switches from the dot
  letter to the dash letter as the hold crosses the dash length.
- **Dead ends** (H, V, F, L, P, J, B, X, C, Y, Z, Q, O): the readout shows
  `END` and the timer bar turns gold, because no further symbol makes a letter.
- **Colour-blind safe colours** (half-circle button): cyan dots and amber
  dashes instead of green and red. The dot/dash shapes differ as well.
  Saved per browser, like the theme.
