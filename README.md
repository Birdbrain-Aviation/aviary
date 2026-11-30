# Aviary

I built Aviary to make rocketry data analysis straightforward, to create an integrated ecosystem of software for my rocketry projects, and to test everything as thoroughly as I can before flight day.

It's four desktop apps that share one simulator and one file format, plus an Arduino library that lets a real flight computer plug into them:

- **Owl** is the ground station. It reads live telemetry over serial or UDP, shows altitude, speed and flight state, and points you at the rocket after landing.
- **Heron** is the flight data analyzer. Drop in a log from a flight computer (or an OpenRocket export) and it finds the events, checks the sensors, and compares the flight to a simulation.
- **Mockingbird** tests a flight computer before it ever flies. It streams a simulated flight to the board, injects faults like a noisy barometer or an early motor burnout, and grades whether the pyro channels fired when they should have.
- **Crow** designs the rocket before it's built. It flies a rocket hundreds of times with the flight day varying (wind, motor, mass, drag, a flight computer that isn't perfect), scores every flight against goals you write in plain words, and can change the design by itself to score better.

They run on Windows and Linux (64-bit PCs and Raspberry Pi 4/5).

![Heron showing a sample flight](docs/screenshots/heron.png)

## Download

Grab the latest build from the [Releases page](https://github.com/Birdbrain-Aviation/aviary/releases).

- **Windows:** unzip and run `Owl.exe`, `Heron.exe`, `Mockingbird.exe` or `Crow.exe`.
- **Linux:** unpack the tarball and run `./install.sh` to add the apps to your applications menu. Serial ports need your user in the `dialout` group.

The full user guide is [`docs/Read me.html`](docs/Read%20me.html) (it's also included in the download).

### Antivirus warnings

Windows will probably warn you about the apps, and some antivirus programs may block them. That's because the `.exe` files aren't code-signed (a signing certificate costs money every year), and small unsigned programs that open network ports and talk to serial devices tend to get flagged by default. It's a false positive, but you shouldn't just take my word for it. Here's what you'll see and what to do:

- **"Windows protected your PC" (SmartScreen):** click **More info**, check that the file is `Owl.exe`, `Heron.exe`, `Mockingbird.exe` or `Crow.exe`, then **Run anyway**. This only happens the first time.
- **Windows Defender quarantines or removes a file:** open Windows Security, go to **Virus & threat protection > Protection history**, find the Aviary file, and choose **Restore**. If it keeps happening, add an exclusion for just the Aviary folder (not your whole drive).
- **Avast, AVG, Norton and others:** restore the file from the program's quarantine and add the Aviary folder as an exception.
- **Your browser blocks the download:** open your downloads list and choose **Keep**.

If you'd rather not trust a prebuilt download:

- Compare the file's SHA-256 checksum with the one listed on the release page. In PowerShell: `Get-FileHash .\Aviary-1.3.0-windows.zip`
- Upload the file to [VirusTotal](https://www.virustotal.com) to see what dozens of scanners say. One or two generic flags on an unsigned Go program is normal.
- Build it yourself from this source (see [Building from source](#building-from-source)). It's the same code.

Don't turn your antivirus off to run Aviary. Allowing the one folder is enough.

If you hit a false positive, you can report it to Microsoft at [microsoft.com/wdsi/filesubmission](https://www.microsoft.com/wdsi/filesubmission), which usually clears it for everyone after review.

## Mockingbird

![Mockingbird after a passing test](docs/screenshots/mockingbird.png)

Mockingbird runs a flight computer through a set of test flights: a normal flight, a noisy barometer, a pressure spike from an ejection charge, data dropping out near apogee, a weak motor, a charge that doesn't go off, the board restarting mid-flight, a gusty crosswind, a tilted launch, and more. The simulated rocket can tilt: the rail can lean and the wind turns it, and the sensors read in the board's own axes. Each test grades every deployment and ignition (including holding an upper stage that's past its tilt limit), scores the board's own altitude and speed estimates against the simulation's truth, and for a rocket with airbrakes, grades apogee against a target as the board opens and closes them, and checks they are shut under power and when a parachute comes out. You can write your own tests, run a Monte Carlo batch, replay a real flight log from Heron, and print a one-page report of a test or a whole set. There's a built-in virtual flight computer so you can try it without hardware.

To test your own board, add the [MockingbirdHIL](arduino/MockingbirdHIL) library to your flight computer code. It feeds the board simulated barometer, accelerometer, gyro and GPS readings and reports pyro outputs and state changes back to Mockingbird. The library has two examples: a minimal one to try first and one showing how to drop it into existing flight code.

## Owl

![Owl after a demo flight](docs/screenshots/owl.png)

Owl figures out which fields your telemetry has (altitude, GPS, battery, signal strength and so on) from the incoming lines, records every flight, and keeps a recovery panel with distance and bearing from the pad or from your laptop, plus a QR code that opens the landing spot on your phone. Map tiles you look at are saved so the map still works at a field with no signal.

Owl can also put its readouts on your phone. Press **Phone** in Owl and the laptop serves a small companion app over Wi-Fi (or your phone's hotspot) that you add to your home screen; there's nothing to install from an app store. It shows the flight live, and its recovery screen points at the rocket from where you're standing using the phone's own GPS and compass. It keeps working from the rocket's last position after you walk out of Wi-Fi range. iPhones only allow GPS and compass on secure pages, so Owl makes its own certificate that you trust on the phone once; the setup page walks you through it.

## Heron

Heron gives you apogee, top speed, burnout, descent rates and landing speed at a glance, flags sensor problems, and lets you compare several flights side by side. It reads Owl recordings and Mockingbird runs directly, and can turn a real log into a Mockingbird replay so you can re-fly it against new code.

## Crow

![Crow after a run of a dual-deploy rocket](docs/screenshots/crow.png)

Crow answers "will this rocket do what I want on a real flight day?" Give a rocket profile a shape (nose, fins, shoulders, boattail, and where each stage balances) and Crow works out its stability and its drag at every speed from the shape, then flies it with a tilting, rotating rocket in wind that grows with height and gusts. Each flight draws its own day: motor impulse, mass, drag, wind speed and direction, rail angle, temperature, how the parachutes open, the ejection delay, and for airbrakes, how well the flaps work and whether they jam. The flight computer is rated 1 to 10 and makes its decisions (deployments, staging, airbrakes) from noisy, lagging measurements, not from the true flight.

Write goals the way you'd say them ("apogee 820 ft, flight time between 41 and 44 s, land under 20 ft/s"), or "ARC" for the American Rocketry Challenge scoring, and every flight gets a score (lower is better). Results show the pass rate, how each goal went, safety checks (rail exit speed, stability), which inputs move the score most, and the best, median and worst flights to watch. Iteration mode then changes the parts you allow (fin size and count, nose, ballast, parachute size and type, deploy altitude, airbrake area, even the motor) a little at a time, keeps what helps, and runs until you stop it; the best design saves as a new rocket profile that Mockingbird and Heron can use.

The shape model is checked against RocketPy and OpenRocket in `tests/aero.test.js`: RocketPy's Calisto example reaches 3301 m in Crow against RocketPy's 3306 m with no wind, and the ARC rocket Emperor 318.5 m against OpenRocket's 320.6 m. Crow's earlier Python version (0.1.x) saved configs that import straight in.

## Research bench

[`bench/`](bench) asks a research question: *can LLMs write effective, safe flight-computer code for model rockets?* It compiles an ordinary Arduino sketch (real Adafruit library calls, `digitalWrite` on the pyro pins, `Servo`, `EEPROM`) for a virtual board on your PC, flies it through Mockingbird's tests in lockstep with the simulator, and grades effectiveness and safety separately, with every failure rated critical, serious or minor. It has three task tiers (dual deploy, two stages with a tilt lockout, airbrakes to a target apogee), each with a plain prompt and a safety-requirements prompt for the models, a reference firmware that passes every test, and hand-planted bugs plus automatic mutation testing that show how much a pass is worth. `node bench/bench.mjs batch <folder> --task dual-deploy --out results/` grades a folder of sketches into JSON and CSV. See [bench/README.md](bench/README.md).

## How the code fits together

- `cmd/owl`, `cmd/heron`, `cmd/mockingbird`, `cmd/crow`: one small Go program per app. Each serves its interface on `127.0.0.1` (ports 47710, 47720, 47730 and 47740, fixed so Edge remembers serial-port permissions) and opens it in an Edge app window. It also stores settings and files, relays UDP telemetry for Owl, and caches map tiles. The app quits when its window closes.
- `host/`: that shared Go code. `host_windows.go` finds the Documents folder (OneDrive-aware) and Edge or Chrome.
  - `host/companion.go`: Owl's phone companion server: HTTPS with a local certificate authority it makes once, a pairing key, and read-only live data. `firewall_windows.go` adds the Windows Firewall rule for it.
- `web/`: the interfaces (plain HTML, CSS and JavaScript modules, no build step), embedded into each program.
  - `web/shared/js/sim.js`: the flight simulator (tilting ascent with weathercocking, wind and gusts, stages, clusters, recovery, airbrakes, ISA atmosphere, sensor models). A profile with a shape flies with the aerodynamics from `aero.js`; one without flies as before.
  - `web/shared/js/aero.js`: aerodynamics from a rocket's shape: Barrowman center of pressure and lift, drag build-up against Mach (friction, nose and body pressure, base, fins, rail buttons), and stability.
  - `web/crow/engine/`: Crow's engine: studies and flight-day variation, the flight computer model, goals and scoring, safety checks, sensitivity, and iteration mode. `web/crow/worker.js` and `pool.js` fly batches on Web Workers.
  - `web/crow/motors/`: the starter set of motor thrust curves Crow ships with (from RocketPy and ThrustCurve.org).
  - `web/shared/js/hil.js`: Mockingbird's engine: the wire protocol, fault injection, closed-loop pyro handling, grading, and the virtual flight computer.
  - `web/shared/js/analysis.js`, `flightlog.js`: Heron's log reader and flight analysis.
  - `web/shared/js/health.js`, `replay.js`: Heron's sensor health checks, and turning a log into a Mockingbird replay.
  - `web/shared/js/telemetry.js`, `fields.js`, `map.js`, `qr.js`: Owl's line parser, field recognition, tile map and QR codes.
  - `web/companion/`: the phone app Owl serves (live readouts, and a recovery arrow from the phone's GPS and compass), and `web/owl/companion.js`, Owl's side of it.
  - `web/shared/js/flight3d.js`, `flightviz.js`: the 2D and 3D flight animation (WebGL terrain from cached elevation tiles, no libraries).
  - `web/shared/js/serial.js`: Web Serial (Edge and Chrome).
- `arduino/MockingbirdHIL`: the Arduino library for flight computers.
- `bench/`: the research bench: a virtual Arduino board with stand-in sensor libraries, the command-line runner, task specs and prompts, reference firmware, and planted-bug testing.
- `tools/winres`: writes the Windows icon, version and manifest resources (standard library only).

## Building from source

You need Go 1.24 or newer. The icons also need `rsvg-convert` and ImageMagick.

```sh
./build-windows.sh          # build/windows/Owl.exe, Heron.exe, Mockingbird.exe, Crow.exe
./build-linux.sh            # build/linux/Aviary-<version>-linux-amd64.tar.gz and -arm64.tar.gz
```

On Windows without the icon tools: `go build -ldflags "-H windowsgui" -o Owl.exe ./cmd/owl` (same for heron, mockingbird and crow).

For development, `go run ./cmd/owl` opens the app in your browser. The interface is embedded when the program builds, so after editing anything in `web/`, close the window and run it again.

## Tests

```sh
./build-native-tests.sh     # compiles the Arduino examples to run on this PC
node --test tests/*.test.js # simulator, aerodynamics, Crow's engine, analysis, protocol, grading, QR, the library end to end, and the research bench (needs g++)
tests/restart.sh            # starts all four apps without windows for the browser tests
python3 tests/ui_mockingbird.py && python3 tests/ui_mockingbird_serial.py && python3 tests/ui_owl.py && python3 tests/ui_heron.py && python3 tests/ui_crow.py
```

The browser tests use Playwright for Python. `ui_mockingbird_serial.py` connects a stand-in serial port to the compiled `MockingbirdTry` example, so the interface, serial code, protocol and library all get exercised together. `ui_mockingbird_usb_restart.py` does the same for a restart test on a board whose USB port drops while it restarts, and `ui_mockingbird_restart_dud_report.py` covers the restart and dud-charge tests and the printed reports, and `ui_mockingbird_tilt_airbrakes.py` the airbrakes, the tilted launch and a Monte Carlo batch against a target.

## Safety

These are tools for testing and watching flights, not a replacement for the NAR/TRA safety codes. A passing Mockingbird test means the flight computer handled the simulated cases, not that it can't fail. Keep pyro channels disarmed until the rocket is on the pad.

## License

MIT. See [LICENSE](LICENSE).
