# Crow's starter motor library

63 thrust curves (RASP .eng), mostly 54, 75 and 98 mm high-power motors,
copied from RocketPy's motor data (github.com/RocketPy-Team/RocketPy,
`data/motors`, MIT License, Copyright (c) 2018 Giovani Hidalgo Ceotto). The
curves themselves are manufacturer data as published on ThrustCurve.org.
RocketPy's `Cesaroni_M1101.eng` is left out: it has no header line (name,
size, masses), so it can't be used as a motor.

Crow lists these alongside any .eng or .rse files in your own
Documents/Aviary/Motors folder. For anything not here (small motors
especially), download the file from thrustcurve.org into that folder.

`index.json` lists the files, so the app can load them without a directory
listing; `tests/crow.test.js` checks that it matches the folder.
