# Pocket Morse

A Morse code trainer built like a small piece of hardware. You key letters on a
big orange KEY, watch each dot and dash light its way down an LED tree of all 26
letters and the digits 0 to 9,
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
reached is typed into the readout. The dash and dot pads (`F` and `J`) key one
symbol each, and tapping any letter on the board plays it and lights its path.

While you key, the two letters one more dot or dash would reach glow faintly, and
a gauge on the KEY shows when a hold turns from a dot into a dash.

### Encode: hear and see a message

Type a message of any length (letters, digits and `. , ? /`) and press
Play. It is sent as Morse with sound, the board lights each character's path, and
a tape below shows every character with its dots and dashes. Tap Play again to
pause and resume; hold it to stop. The letter being sent stays in the middle of
the tape, a little larger; scroll the tape to look back or ahead, and it comes
back to the playing letter on its own. Presets cover the
classics, from SOS, CQ and 73 to the prosigns AR, KN, BT and SK; the **?** key
explains what each one means. The copy key puts the Morse on your clipboard.

A prosign is two letters sent as one signal with no gap, written with a bar over
them. Type one as `<SK>`.

### Quiz: practise until it sticks

- **Letters, digits or words.** Key single letters (all, the top 10, the short
  ones or the hard ones), the digits 0 to 9, or whole words letter by letter at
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
  Tap it for your stats: best streak, letters met, accuracy, every letter's level
  from new to solid, and the letters to practise next.
- **Light and dark themes**, and colour-blind safe LED colours (blue and amber
  instead of green and orange), in the settings sheet.
- Works with a keyboard, a mouse or touch, and holds still when your system asks
  for reduced motion.

## Controls

| Input | Action |
| --- | --- |
| Hold `Space` or the KEY | Key a symbol: short for a dot, long for a dash |
| `J` or `→`, the dot pad | A dot |
| `F` or `←`, the dash pad | A dash |
| `Backspace` | Delete the last symbol or letter |
| Tap a letter on the board | Hear it and see its path |
| Board corner keys | Top left `0–9`: keep the digits on the board. Top right zoom: tap to unlock the board (drag, pinch or scroll to zoom), hold to follow. Bottom left: space. Bottom right: delete (hold to clear) |
| Speed wheel | Drag sideways, scroll, or arrow keys when selected |

`Space` always keys, even when another button has focus; `Enter` still presses a
focused button.

## How the board works

Every character is a path from the antenna at the root: one step per symbol. On
the wide board, dashes branch to the left and dots to the right; on phones the
same tree is turned on its side (dashes up, dots down). Letters take one to four
steps; the digits sit one level further out, five steps each (1 to 5 start with
dots, 6 to 0 with dashes). Three digits pass a code that is not a character on
the way, so those spots are small blank junctions. Every character starts again
at the root, so keying a word is simply one path per character, wherever each
one sits.

The punctuation and prosigns are understood everywhere you key and in Encode,
but are not drawn: their six-symbol paths would crowd the board, so the board
lights them as far as it goes.

### Letters first, digits when needed

The board shows the 26 letters by default, drawn larger. The digits fold in by
themselves when something needs them (the 0 to 9 quiz set or a digit in an
Encode message), or stay on when you press `0–9`. The board keeps one size
either way, so nothing below it moves.

While you key on the letters board, only the digit branch you are heading for
grows out like roots: faint two steps away, brighter one step away, lit on your
path. The view eases out to hold them, and they pull back once the letter is
done (a keyed digit stays a moment longer).

### Zoom and follow

Tap the zoom key to unlock the board: drag to move, pinch or scroll to zoom,
and a plain tap still plays a letter. Tap it again to lock the whole board back
in view. Hold it to follow: the board frames the letter you are keying, the
letter Encode is playing, or (with the hint on) the quiz target, and eases back
out when things go quiet.

Where no further character branches off (such as 5, 0 or Q), the readout shows
`final`: one more symbol cannot make a character.

### Keying without a gap

Morse needs a short pause between characters. If you start the next one too
soon, the symbols run together, and Pocket Morse untangles them by timing
(`src/decoder.js`):

- When a run stops being the start of any character (S then O keyed with no gap
  is `...---`), it is split at your longest pause, so you get S and O rather
  than losing what you keyed.
- A run of five or more symbols with one pause clearly longer than the rest
  (at least three dots long, and three times the others) is two characters: `...`
  then `--` with a hesitation is S and M, while an even `...--` is 3.
- Letters (four symbols or fewer) are never second-guessed, so slow or uneven
  keying of a letter reads as that letter.

A fuzz test keys thousands of random messages at random speeds and checks that
no symbol is ever lost.

## Run it

Needs [Bun](https://bun.sh). The project uses [Vite+](https://viteplus.dev)
(the `vp` command) and plain JavaScript, CSS and SVG, with no framework.

```bash
bun install
bun run dev        # http://localhost:5173
bun run test       # decoder timing rules, board layout rules, Morse helpers, word levels
bun run lint
bun run build      # static site in dist/
bun run preview    # serve dist/
```

`dist/` uses relative paths, so it can be hosted from any folder or static host.

## Project layout

```
index.html            markup and shared SVG definitions (LED mask, glow filters)
src/main.js           app state, keyer, encode and quiz modes, settings, the frame loop
src/tree-data.js      letters, digits, signs and prosigns; the board tree; LED palettes; Morse helpers
src/decoder.js        turns keyed symbols into characters, with the timing rules above
src/layout.js         where each letter and digit sits on the wide and the tall board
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

