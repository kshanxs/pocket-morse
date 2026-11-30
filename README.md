# Pocket Morse

A single-page "pocket hardware" Morse code trainer: a glowing 26-letter binary
tree rendered as a micro-LED PCB, a dot-matrix LED agent face, a Web Audio CW
sidetone, and keyer / encode / quiz modes.

Built with [Vite+](https://viteplus.dev) (the `vp` command) and [bun](https://bun.sh).
No framework: plain ES modules, CSS and SVG.

## Run

```bash
cd pocket-morse
bun install          # from bun.lock
bun run dev          # vp dev, http://localhost:5173
bun run test         # vp test: tree data and board layout rules
bun run lint         # vp lint src
bun run build        # vp build, static site in dist/
bun run preview      # serve dist/
```

`dist/` uses relative paths, so it can be hosted from any folder.

## Looks

A pocket synth-style instrument: a bead-blasted aluminium body (light theme,
the default) or anodised graphite (dark), with true-black OLED screens in both
themes. Keys are flat and matte: dark pads for dash and dot, one signal-orange
KEY (and Play), light keys for chips and the numbered mode keys, each with an
indicator LED. Labels are lowercase mono print; the decoded text uses Doto, a
dot-matrix face.

The LEDs only light on the black screens, so they use the same colours in both
themes: green dots and orange dashes, or blue and amber with the colour-blind
safe palette. Theme and palette are chosen in the settings sheet (the
sliders button in the top strip) and saved per browser.

Below the readout sits the control module: numbered mode keys (keyer,
encode, quiz) with indicator LEDs, and the speed thumbwheel (drag it
sideways, scroll it, or use the arrow keys). Each mode's panel shares one
slot, so the board and keys never move when the mode changes. The antenna
at the root of the board broadcasts slowly at rest and fast, in the signal
colour, while a tone plays.

The status face (13 x 9 dots, in the readout) reacts to what you do: it
watches while you key, pops into ^ ^ eyes with confetti in the signal colours
when a letter decodes, a quiz answer is right or a message finishes playing,
shows amber X X eyes that jitter when a pattern is not a letter or an answer
is wrong, and types out the Morse of your message in green dots and orange
dashes while you type it in encode. All of it is CSS tokens at the top
of `src/styles/main.css` (`html[data-theme]` x `html[data-palette]`), kept in
step with `PALETTES` in `src/tree-data.js`.

## Structure

```
index.html            markup + SVG defs (hex LED mask, bloom filters)
vite.config.ts        Vite+ config (dev, build, test, lint)
src/styles/main.css   design tokens (2 themes x 2 LED palettes), device, keycaps,
                      toolbar, settings sheet, responsive + reduced-motion rules
src/tree-data.js      the 26 letters as a tree (data only), palettes, lookups
src/layout.js         where each letter sits: one grid, one direction rule,
                      wide board (tablet/desktop) and tall board (phones)
src/layout.test.js    tests: no crossing lines, the direction rule, Morse text
src/spring.js         damped-spring physics helper
src/motion.js         reduced-motion check used by the springs and particles
src/pcb.js            draws the board from a layout; taps go to the nearest letter
src/tree-hl.js        path highlighting, next-letter preview, commit shimmer
src/audio.js          click-free Web Audio CW sidetone, chimes, iOS unlock
src/agent.js          the agent face: a 13x9 dot-matrix LED display (idle,
                      keying, decoded and error expressions, blinks)
src/fx.js             particle burst on successful decode
src/main.js           app state, keyer logic, encode + quiz modes,
                      settings, the single rAF physics loop
```

## Controls

| Input | Action |
|---|---|
| Hold `Space` / thumb KEY button | key a letter (short = dot, long = dash) |
| `H` / `→` or dot paddle | dot |
| `G` / `←` or dash paddle | dash |
| `Backspace` | delete last decoded letter |
| Tap any LED letter on the board | inspect: plays + lights that letter's path |

Modes (bottom toolbar): **Keyer** (free practice), **Encode** (type a message,
play it as CW with live tree lighting, copy its Morse pattern), **Quiz**
(key the letter shown, with or without its hint, streak and accuracy,
letter sets to practise; while the hint is shown, the target letter glows on
the board as a gold LED).

The settings sheet holds the look, theme, speed, sound, glow, LED grid and
colour-blind safe colours. The speed slider scales every timing: the dash threshold, the letter
auto-commit gap and all playback speeds.

## Notable fixes vs. the original single-file build

- **Sound**: audio context unlocked on first user gesture (`touchstart`,
  `pointerdown`, `keydown`), retried on `visibilitychange` — fixes silent
  audio on iOS/Safari and Android/Chrome. `stopTone()` no longer reads a
  possibly-null gain before scheduling its release ramp (no release click).
- **Architecture**: split into 9 source files; zero duplicated state;
  the rAF physics loop steps node + trace + agent springs in one clamped
  frame.
- **UI/UX**: quiz best-streak + difficulty filters, copy-Morse button,
  success particle burst, accessible quiz badge (`aria-live` readout).
- **Version 3**: two looks x two themes; the readout and mode panels live on
  the device, so KEY stays above the toolbar in every mode; 44px touch
  targets; text contrast of at least 4.5:1 in every look; pinch zoom works;
  the springs, blinks and particles respect `prefers-reduced-motion`.

## The board

One rule holds for every letter. On the dash side (first symbol a dash),
a dash goes left and a dot goes down. On the dot side, a dot goes right
and a dash goes down. All 26 letters sit on one grid with no crossing lines.
A few lines span more than one cell (T→M, E→A, I→U, N→D) because they
have to clear the branch below.

- **Phones (≤ 560px wide)** get a tall board: the same tree turned on its
  side (dashes up, dots down from the antenna, depth to the right). It
  shrinks to keep KEY above the toolbar, but never below 72% size. The wide
  board does the same on short desktop screens, down to 60%.
- **While keying**, the two letters the next dot or dash would reach glow
  faintly, and the readout shows them (e.g. `·I —A`). While KEY is held,
  the letter you would get right now glows brighter. It switches from the dot
  letter to the dash letter as the hold crosses the dash length.
- **Dead ends** (H, V, F, L, P, J, B, X, C, Y, Z, Q, O): the readout shows
  `end` and the timer bar turns gold, because no further symbol makes a letter.
- **Colour-blind safe colours** (settings sheet): cyan dots and amber
  dashes instead of green and red. The dot/dash shapes differ as well.
  Saved per browser, like the theme.
