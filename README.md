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

Two looks, each with a dark and a light theme, chosen in the settings sheet
(the speed button in the toolbar) and saved per browser:

- **Instrument**: one plain handheld, black in the dark theme and white in
  the light one. Colour only comes from light: the LEDs, the KEY lamp and the
  dot and dash shapes.
- **Synth**: an anodised (dark) or aluminium (light) body with colour-coded
  keys: a yellow KEY and Play, paddles with coloured dot and dash marks,
  numbered mode keys and lowercase mono labels.

The light theme is light all the way through, displays and LED board
included; the LEDs use deeper colours there so they read on a pale surface.
It comes in seven tints (Paper, Butter, Apricot, Rose, Sky, Mint, Lilac;
Butter by default), picked with the colour swatches in the settings sheet.
Each tint is one OKLCH hue applied to every surface at the same lightness
steps, so contrast is the same in all of them. Each tint also has a deeper
accent hue for the KEY (Synth), Play, selected mode, chips and switches, as in
Material 3's tone roles; the board lines are tinted ink, and lit LEDs use
mid-tone colours that stay at least 3:1 on every tint.

Both are pure CSS: `html[data-design]` x `html[data-theme]` select a token set
at the top of `src/styles/main.css`. The decoded text uses Doto, a dot-matrix
face; the interface uses Inter and JetBrains Mono.

## Structure

```
index.html            markup + SVG defs (hex LED mask, bloom filters)
vite.config.ts        Vite+ config (dev, build, test, lint)
src/styles/main.css   design tokens (2 looks x 2 themes), device, keycaps,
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
