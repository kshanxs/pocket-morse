# Pocket Morse

A Morse code trainer built like a small piece of hardware. You key letters on a
big orange KEY, watch each dot and dash light its way down a 26-letter LED tree,
and practise with encode and quiz modes, including whole words and listening by
ear. It runs in any browser, fits on one phone screen, and needs no install.

![Pocket Morse on desktop, light theme](docs/screenshot-desktop.png)

<p>
  <img src="docs/screenshot-phone-quiz.png" alt="Word quiz on a phone, dark theme" width="270" />
  <img src="docs/screenshot-phone-encode.png" alt="Encode mode on a phone, dark theme" width="270" />
</p>

## What you can do

### Keyer: learn by keying

Hold the KEY (or `Space`): a short press is a dot, a long press is a dash. Each
symbol lights the next branch of the tree. Stop for a moment and the letter you
reached is typed into the readout. The dash and dot pads (`G` and `H`) key one
symbol each, and tapping any letter on the board plays it and lights its path.

While you key, the two letters one more dot or dash would reach glow faintly, and
a gauge on the KEY shows when a hold turns from a dot into a dash.

### Encode: hear and see a message

Type a message (up to 32 letters) and press Play. It is sent as Morse with sound,
the board lights each letter's path, and a tape below shows every letter with its
dots and dashes. Ten presets cover the classics, from SOS and CQ to QSL and SK;
the **?** key explains what each one means. The copy key puts the Morse on your
clipboard.

### Quiz: practise until it sticks

- **Letters or words.** Key single letters, or whole words letter by letter, at
  three levels: easy words use only E T I A N M, medium adds the three-symbol
  letters, hard uses them all.
- **By ear.** The letter is hidden and played instead: listen, then key it.
- **Hint.** Shows the dots and dashes (and, when you can see the letter, where it
  sits on the board). Turn it off to test yourself.
- **It adapts.** Letters you miss, and letters you have not met yet, come up more
  often.
- Streak, best and accuracy on a small scoreboard, with a callout every five in a
  row and on each new best.

### Everything else

- **Speed** from 8 to 26 words per minute on a thumbwheel: drag it, scroll it or
  use the arrow keys. It clicks, with a detent you can feel on phones.
- **Haptics on phones.** The KEY clicks down and up, a firmer pulse marks the
  moment a hold becomes a dash, and played Morse (Encode, board taps, the quiz)
  buzzes in time with the tone, so you can learn it by feel. Right, wrong and
  streak callouts each have their own pattern. Android vibrates fully; iPhones
  (iOS 18+) get light ticks. Turn it off under Settings → Haptics.
- **Install it as an app.** Add to Home Screen (iPhone) or Install (Android,
  desktop Chrome and Edge). After the first visit it works offline, full screen.
- **A status face** in the readout reacts as you go: it watches while you key,
  pops into ^ ^ eyes with confetti when you get it right, shows amber X X eyes
  when a pattern is not a letter, and types out your message while you write it.
- **Light and dark themes**, and colour-blind safe LED colours (blue and amber
  instead of green and orange), in the settings sheet.
- Works with a keyboard, a mouse or touch, and holds still when your system asks
  for reduced motion.

## Controls

| Input | Action |
| --- | --- |
| Hold `Space` or the KEY | Key a symbol: short for a dot, long for a dash |
| `H` or `→`, the dot pad | A dot |
| `G` or `←`, the dash pad | A dash |
| `Backspace` | Delete the last symbol or letter |
| Tap a letter on the board | Hear it and see its path |
| Speed wheel | Drag sideways, scroll, or arrow keys when selected |

`Space` always keys, even when another button has focus; `Enter` still presses a
focused button.

## How the board works

Every letter is a path from the antenna at the root: one step per symbol. On the
wide board, dashes branch to the left and dots to the right; on phones the same
tree is turned on its side (dashes up, dots down). Every letter starts again at
the root, so keying a word is simply one path per letter, wherever each letter
sits.

If you start the next letter before the pause, the symbols run together (S
then O keyed with no gap is `...---`). When that makes a code that is not a
letter, Pocket Morse splits it at your longest pause, so you still get S and O
rather than losing what you keyed.

Letters with no further branch (such as H, O or Q) are dead ends: the readout
shows `end`, because one more symbol cannot make a letter.

## Run it

Needs [Bun](https://bun.sh). The project uses [Vite+](https://viteplus.dev)
(the `vp` command) and plain JavaScript, CSS and SVG, with no framework.

```bash
bun install
bun run dev        # http://localhost:5173
bun run test       # board layout rules, Morse helpers and the word levels
bun run lint
bun run build      # static site in dist/
bun run preview    # serve dist/
```

`dist/` uses relative paths, so it can be hosted from any folder or static host.

## Project layout

```
index.html            markup and shared SVG definitions (LED mask, glow filters)
src/main.js           app state, keyer, encode and quiz modes, settings, the frame loop
src/tree-data.js      the 26 letters as a tree, LED palettes, Morse helpers
src/layout.js         where each letter sits on the wide and the tall board
src/pcb.js            draws the board; taps go to the nearest letter
src/tree-hl.js        path lighting, next-letter preview, commit shimmer
src/agent.js          the 13 x 9 dot-matrix status face and its animations
src/audio.js          Web Audio sidetone, chimes and the wheel's click
src/haptics.js        vibration patterns, and the iPhone switch-tick fallback
public/sw.js          service worker: offline cache (page network-first, assets cache-first)
public/manifest.webmanifest, public/icons/   install name, colours and icons
src/words.json        quiz words in three levels
src/fx.js             confetti bursts
src/spring.js         damped springs for the motion
src/motion.js         the reduced-motion check
src/styles/main.css   design tokens (two themes, two LED palettes) and every component
src/*.test.js         tests
```

## Design notes

- **One accent.** The device is grey aluminium (light) or graphite (dark). Its
  screens are black in both themes, so the LEDs keep the same colours everywhere.
  Orange is reserved for the KEY, Play and indicator lights.
- **Nothing jumps.** The three modes share one panel that is always as tall as the
  tallest of them, so the board and keys stay put when you switch.
- **Phones first.** The whole device fits on one screen from 360 x 740 up to large
  phones; rows that cannot fit (presets, long messages) scroll sideways instead.
- **Sound that works on phones.** Audio starts on the first tap or key, keeps
  trying until the browser allows it, and plays through the iPhone silent switch.

