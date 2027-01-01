# Design prompt

One prompt that describes the look of the panel. Give it to a designer or an AI tool to make a matching page.

> Design a calm, tactile operations console. It should feel like a well-made physical instrument: soft graphite and silver surfaces, one acid-lime signal colour, and data drawn as small marks instead of big coloured charts.
>
> **Surfaces.** Work in layers from back to front: a cool grey desk (`#cdd1d5` light, `#0b0c0d` dark); a large rounded canvas on it (`#e3e6e9` / `#141518`); cards on the canvas (`#f8f9fa` fading to `#f3f5f6` / `#202226` fading to `#1d1f23`); wells pressed into cards (`#dee1e5` / `#101113`); and raised tiles that catch light (`#ffffff` / `#2b2e33`). Each raised layer has a 1px light top edge and a soft, low shadow. No blue tint, no glass, no strong borders.
>
> **Colour.** Almost everything is ink (`#131417` / `#f1f3f4`) or grey. Lime `#d4f54a` means exactly one thing: live, or waiting for you. Use it for the active marker, counts that need attention and status dots, always with dark text on it and a faint glow. Red-orange `#ff5b3d` is only for failure. Nothing else is coloured.
>
> **Shape.** Canvas and cards 22 to 24px corners, inner tiles 12 to 16px, buttons, filters and status labels fully round.
>
> **Type.** Outfit for everything people read: page titles 34px at a light weight, card titles 17px, text 15px, and key numbers very large and thin (about 72px, weight 250). Geist Mono for what machines produce: breadcrumbs and column headings in small spaced capitals, times, versions, commit ids, commands and measurements.
>
> **Navigation.** No side menu. One floating black capsule across the top holds the logo, the four main pages with icons, and the terminal, theme and sign-out buttons. The open page sits on a raised tile with a short glowing lime bar on the capsule's lower edge. On phones the pages move to a second row inside the capsule.
>
> **Buttons.** One primary button per area: a black pill with a soft gradient in light mode, a white pill in dark mode. Secondary buttons are raised pills with a thin edge. Deleting uses red text, never a red block.
>
> **Data.** Show history as marks: a dot grid with one column per day and one dot per event (solid = worked, red = failed, pale = nothing), a thin line with a small label at "today"; rows of 24 short vertical ticks for recent runs; measurements as tick strips. Status is a round label with a dot. Things that need a decision go in a "Needs you" card: the first on a raised tile, the rest on tiles with fine diagonal lines. Only draw real data.
>
> **Rows.** Lists and tables sit inside a card with thin separators, a strong name and a quieter second line, and a soft highlight on hover.
>
> **Both modes** are designed, not inverted: in dark mode surfaces get lighter towards the front, and shadows give way to light edges. Keep text contrast at 4.5:1 or better, show a clear keyboard focus, and respect reduced motion.
