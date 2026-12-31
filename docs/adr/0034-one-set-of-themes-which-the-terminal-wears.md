# One set of themes for Booster, Casterm and Castro, which the terminal wears

Castro drew in the terminal's own colors, whatever those were ([ADR-0028](0028-castro-draws-the-agents-screen-over-an-unforked-pi.md)), so it looked like Casterm there and like nothing in particular elsewhere.
Booster, Casterm and Castro are used side by side, and now have one design: the same six themes, and one form for a theme of your own, which is Booster's.

Castro has the terminal take the theme's colors as its own while a full screen of Castro's is on it, with the sequences terminals have for that (OSC 4, 10, 11 and 12), and goes on asking the terminal for its colors as before.
A terminal that wears one of the shared themes is known by the colors it tells, and each thing then has the color the theme names for it, where Castro otherwise makes them from the terminal's palette.
Casterm and Booster wear a theme of their own, so there Castro only follows, and has nothing to be told.

The theme is Ember unless `theme` under `[look]` names another, which `/look` does where you see it; `terminal` keeps the terminal's own colors, as before.

## Considered Options

- Painting the theme's ground behind every cell: it leaves the terminal alone, but the margins around the cells keep the terminal's color, and whatever pi or an extension draws without a ground of its own would show that through.
- A theme only for pi's own theme setting: pi's themes know nothing of the ground, so on a light terminal a dark theme cannot be read.
- Having Casterm tell Castro its theme through its socket: a second way to say what the terminal says already, and none for Booster or any other terminal.
- A list of the terminals that can take colors: Castro asks once more after the first time, and one that still tells its own colors keeps them, which says it without a list.

## Consequences

- The terminal has to get its own colors back whenever Castro leaves it: as it ends, and as it stops for your editor or Ctrl+Z.
  It gets them first, since pi then writes the conversation into the scrollback, where a theme's light words could not be read on a light ground.
  One that restarts in place leaves the theme on, and tells the Castro that follows what the colors were.
- pi's regular mode draws in the scrollback all along, so the terminal keeps its own colors there, as it does for the questions Castro asks before a session.
- A Castro that is killed cannot give them back, so the next one in that terminal does before it looks at them.
  By that it also knows a terminal that has one of the themes by itself, as Casterm's over ssh, which keeps it unless your settings name one.
- Of a theme Castro has the colors of the well, of the terminal and of code.
  How much shows through the glass, how soft it is and how it bends are the window's, in Casterm's and Booster's settings.
  In those two, a theme of your own that changes only the colors of code looks in Castro like the one it is from, as a terminal does not tell them.
- Every theme is dark in a terminal, Frost too, as it keeps terminals dark in all three.
  Whoever wants a light one keeps the terminal's own colors.
- The files of the six are Booster's word for word in all three repositories, and a theme that changes there has to be copied.
