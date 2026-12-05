---
title: SaxFlash
summary: Vintage saxophone, LEDs, steam punk computer bits all held together by solder and velcro. So shiny and chrome. Lighting is sound reactive to the register of the sax.
order: 30
demo: ./saxflash.gif
demoAlt: SaxFlash being played. LED strips along the alto sax glow pink, purple and blue and change colour with the notes, lighting up the player's lap.
diagram: ./saxflash.svg
diagramAlt: How it works. A MAX9814 mic hears the alto saxophone and an SW-420 vibration sensor feels the horn being slapped. A QT Py ESP32-S3 runs an FFT on the sound, picks the note in the alto range, about 139 to 831 hertz, and lights LED strips soldered along the sax in that note's colour, one of twelve; a slap triggers a flash effect. A lithium battery pack through a step-down converter powers everything, so nothing is cabled to the wall.
---

LED strips soldered along an alto sax, with a QT Py ESP32-S3 listening
through a MAX9814 mic, using an FFT to pick out the note being played and
set the colour to match. Slap the horn and the SW-420 vibration sensor sets
off that sweet red white and blue effect. A lithium battery pack and a
step-down converter power the lot, so leave the outlet behind in the dust.
