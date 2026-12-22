# The folder rail

## What ships

The rail is one shape: a card per folder, each with its own tint, the applied
card lifted with a shadow and a hairline accent, the name at full weight. There
is no style switch and no stored key, so a fresh install and an existing account
see the same rail. The `editorial-*.png` pictures are that shape at 1120 and 380
wide, in English and Arabic.

Measured on the fixture, not by eye: every card is 44px high and one width per
viewport (117px at 1120, 99px at 380), every label starts on one axis in each
direction (x=41 in English, x=1008 in Arabic at 1120), and `#folder-rail` carries
no `data-rail-style` attribute at all.

## The two states a person actually meets

`fresh-*.png` is an account with no custom folders: Telegram's built-in All,
Unread, Groups, Channels and Archive, five cards, all 44px, nothing overlapping
the Settings button.

`overflow-*.png` is eighteen folders in a 620px window. The list scrolls rather
than growing past the rail - 928px of content in a 273px box - the Settings
button stays clear, and the last card can be scrolled to. Both are asserted in
`test/ui/folder-rail-rows.js`, and removing the list's scroll turns that harness
red (`the overflowing list actually scrolls, scrollTop 0`).

## Before and after the row work

Four pairs, taken from the same fixture at 1120 and 380 wide, in English and
Arabic: `before-*.png` is main before the row work, `after-*.png` is the branch.

The fixture is six folders - an emoji icon with a long Arabic name, a long
Latin name with no icon of its own, a short name, an Arabic name, a second
emoji, and the built-in tabs - plus fourteen chats with one unread count, so
the same rows appear in every picture.

The narrow pair carries the change that is visible at a glance: at 380 the icons
are not drawn, so the column they would sit in is not spent either - before, the
labels lost 17px to an empty column and "Independent" clipped a syllable earlier
than it had to; after, the labels start where the column used to be.

What the pairs are meant to show: every row is the same height and starts at the
same edge; the icon sits on one axis and the label on another, so an Arabic name
and a Latin name are in the same columns; the applied row is the same box as its
neighbours rather than a different inset; and nothing moves when the window goes
narrow and the icons are dropped.

The three screenshots Bilal sent of Telegram's rail and of Uno's before belong
here beside these, once they are exported from the thread.
