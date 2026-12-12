# Design system: Anodize

Surface mode: Operate (a game people play on phones and laptops). Replaces the earlier navy / orange / Oswald look.

## Direction contract

- **THESIS.** Every robot is a machined part and every tier an anodize dye. The interface is black-anodized aluminium; data lives on laser-etched plates. Refuses the category default of a dark-navy card grid with rank pills.
- **OWN-WORLD.** Graphite-black ground with a faint cool tint, plates one step lighter, hairline etched borders, safety-orange for the one thing that is yours or primary, tier colours that are real anodize dyes (gold, teal, blue, violet, magenta, clear). Type is Big Shoulders Display for numerals and titles, Hanken Grotesk for everything else.
- **STORY.** A player sees their next match first, reads robots as plates with a tier colour at a glance, and never wonders what a colour means.
- **FIRST VIEWPORT.** Desktop: left rail, top bar with washer balance, page title, content on plates. Mobile: bottom tab bar, one column, plates full width.
- **FORM.** Candidate 6 of the grounded list (machine-shop part plates). Seed reference: seed:3207485bdcbbe4d6. Raised with one discipline from the wayfinding challenger: the next match is one monumental line.
- **FINISH.** unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance. (No rasters ship: the mark and icons are SVG.)

## Colour

Strategy: committed neutrals plus tier colour as data, one chrome accent.

| Token | Value | Use |
|---|---|---|
| `--ground` | `#0D0F11` | page |
| `--plate` | `#14171A` | cards, plates |
| `--plate-2` | `#1B1F23` | raised, hover, active row |
| `--plate-3` | `#232830` | pressed, selected fill |
| `--inset` | `#0A0B0D` | inputs, stat wells |
| `--line` | `rgb(230 235 239 / .09)` | hairlines |
| `--line-2` | `rgb(230 235 239 / .18)` | emphasis borders |
| `--ink` | `#E8ECEF` | primary text |
| `--ink-2` | `#AAB3BA` | secondary text |
| `--ink-3` | `#8A949B` | meta (4.5:1 minimum) |
| `--accent` | `#FF7A1F` | yours, primary action, focus |
| `--red` / `--red-ink` | `#D93A40` / `#FF8A8E` | red alliance, destructive |
| `--blue` / `--blue-ink` | `#2F6DE0` / `#8DB2FF` | blue alliance |
| `--ok` | `#3CC9A4` | win, signed up, success |

Tier dyes (the 18 ranks fold into six families; the `+` or `-` stays in the label): S gold `#E8B94A`, A teal `#3CC9A4`, B blue `#5B9BFF`, C violet `#A184F2`, D magenta `#E276B0`, F clear `#B9C1C8`. Tier chips are solid fields with near-black text.

## Type

- Display: Big Shoulders Display, weights 600 to 800, for numerals, page titles, timers, scores. Sentence case. Tracking 0 to 0.01em, never negative on small text.
- Text: Hanken Grotesk 400 / 500 / 600, 15px base, line height 1.5. Tabular figures for every number.
- Scale (px): 12, 13, 15, 17, 20, 24, 32, 44, 64 (timer 72 desktop, 56 mobile).
- No uppercase tracked labels. No italics for emphasis.

## Space, radius, depth, motion

- 4px grid: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64.
- Radius: controls 6, plates 8, modal 12. Robot plates carry a 12px chamfer on the top-right corner (the signature).
- Depth comes from plate steps and hairlines. Only the modal and toast take a neutral shadow.
- Easing `cubic-bezier(.2,.7,.2,1)`. Durations 120 (feedback), 200 (state), 320 (entrance), loader hold 3000.
- Motion: colour/background/opacity/transform only. Reduced motion removes entrances and the loader bounce.

## Signature and moments

- **Signature:** the etched plate. Robot cards, the loader mark, the washer token icon. One chamfered corner, one inner hairline.
- **Moments:** the live match panel (monumental timer, alliance plates in red and blue) and the robot plates in the shop (tier colour as the one bright element).
- **Tokens are washers.** The token currency symbol is an inline SVG washer, not a font glyph.

## Mark

Custom plate-and-F glyph (`public/assets/mark.svg`), flat, one colour, plus a Big Shoulders wordmark. Replaces the FIRST Robotics Competition logo, which is FIRST's trademark. Clear space equals the F's stem width on every side. Minimum size 16px. Trademark and font-licence checks (both fonts are SIL OFL) are still the owner's to confirm.

## Do and don't

- Do: let colour mean something (tier, alliance, you, state). Do: keep chrome quiet.
- Don't: gradients, glows, glass, blur, coloured shadows, emoji, uppercase tracked labels, hype copy, exclamation marks, looping motion of any kind outside the loader.
- The only looping motion allowed: the loader dots (brief-pinned). The live chip's dot is static.
