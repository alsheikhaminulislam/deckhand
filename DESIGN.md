# Design prompt

One prompt that describes the look of the panel. Give it to a designer or an AI tool to make a matching page.

> Design a calm, flat operations console. It should feel precise and quiet: one plain background, thin lines, one acid-lime signal colour, and data drawn as small marks instead of big coloured charts.
>
> **Surfaces.** One flat background for the whole page: white (`#ffffff`) or near-black (`#0f1011`). No cards, gradients, shadows, glows or glass. A 1px line (`#dfe2e6` / `#292c30`) starts each section and separates rows. Only things you type in, logs and hovered rows get a slight tint (`#f3f4f6` / `#191b1e`). A box with a 1px outline is allowed for a chart, a notice, a window or something that waits for a decision.
>
> **Colour.** Almost everything is ink (`#131417` / `#f1f3f4`) or grey. Lime `#d4f54a` means exactly one thing: live, or waiting for you. Use it for the active marker, counts that need attention and status dots, always with dark text on it. Red-orange `#ff5b3d` is only for failure. Nothing else is coloured.
>
> **Shape.** Every corner is between 2 and 5px: 2px on small labels, 4px on buttons, fields and status labels, 5px on windows. Only status and chart dots are round.
>
> **Type.** Outfit for everything people read: page titles 34px at a light weight, section titles 17px, text 15px, and key numbers very large and thin (about 72px, weight 250). Geist Mono for what machines produce: breadcrumbs and column headings in small spaced capitals, times, versions, commit ids, commands and measurements.
>
> **Navigation.** No side menu. One flat black bar across the top, edge to edge, holds the logo, the four main pages with icons, and the terminal, theme and sign-out buttons. The open page has a lighter tile with a 3px lime line on the bar's lower edge. On phones the pages move to a second row.
>
> **Buttons.** One primary button per area: solid black in light mode, solid white in dark mode. Secondary buttons have only a thin outline. Deleting uses red text, never a red block.
>
> **Data.** Show history as marks: a dot grid with one column per day and one dot per event (solid = worked, red = failed, pale = nothing), a thin line with a small label at "today"; rows of 24 short vertical ticks for recent runs; measurements as tick strips. Status is a small outlined label with a dot. Things that need a decision go in a "Needs you" list of outlined boxes, the first with a dark outline. Only draw real data.
>
> **Rows.** Lists and tables sit directly on the page with thin separators, a strong name and a quieter second line, and a soft highlight on hover.
>
> **Both modes** are designed, not inverted: both use the same lines and spacing. Keep text contrast at 4.5:1 or better, show a clear keyboard focus, and respect reduced motion.
