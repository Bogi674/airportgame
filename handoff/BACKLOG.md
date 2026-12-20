# BACKLOG.md

Bugs passed with notice or skipped as minor (see the bug triage rule in `CLAUDE.md`). One line each: task, bug, implication.

* T35 (passed with notice, narrowed in BUG2 on 2026-12-20): the seven opening airlines had repeated ids (0, 0, 0, 3, 3, 3, 6), so a series offered by the second or third airline of a tier was credited to the first. New games number them by index; a save older than version 42 now moves each series to the airline of its group whose fleet alone flies its aircraft type. Still open: a series whose type several airlines of the group fly stays with the first, and saves already stored at version 42 or later keep what they hold. Implication: in an old save some flights may still count toward the wrong airline of the same tier until those series expire.
* T92 (minor, improved in BUG2 on 2026-12-20): the skip to the next morning targets a day in 30 real seconds (2 400 ticks per second). It now runs 60 ms slices and publishes overlays once per slice, but a medium or large airport still cannot step that fast, so the skip runs as fast as the worker allows and takes longer. Implication: the progress bar shows it; nothing else changes.
* R6-11 (minor): the pause menu omits the Help and guide (F1) and Controls rows until their screens exist. Implication: the render shows two more rows than the game does.
* R6-09 (minor): the main menu has no What's new pill because no release notes exist. Implication: the pill from `Main.png` is omitted until release notes exist.
* R6-10 (minor): the wizard shows difficulty, the optional rules, the logo mark and the start season disabled with an "Arrives later" chip, because none of those systems exist. Implication: the wizard matches the renders only in layout for those blocks.
* R6-07b (minor): the Build mode has no build time bar, because no build time exists in the data. Implication: the render shows a time bar the game does not have.

* R6-13 (minor): the map has no night tint, so the Gameplay-Bulldoze shot shows night only on the clock and the day phase icon, and the scenario reaches night through a 21 s timed wait after skip-day that a slow machine may cut short. Implication: the comparison with the render differs in map color at night.
