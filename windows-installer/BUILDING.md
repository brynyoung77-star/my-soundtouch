# Building MySoundTouch-Setup.exe

On Linux (Ubuntu/Debian): `sudo apt install nsis curl unzip`, then `sh build.sh`. The output is `../MySoundTouch-Setup.exe`.

What it does:
- Downloads the official Node.js for Windows x64 (`NODE_VERSION`, default v26.14.0 LTS), checks its SHA-256, and ships `node.exe` renamed to `MySoundTouch.exe`.
- Copies `../app` (lib, public, server.js, package.json). It leaves out the .bat, Docker and test files and swaps `public/speaker.jpg` for `speaker-neutral.jpg`, which is drawn from `speaker-neutral.svg`.
- `installer.nsi` installs to `C:\Program Files\My SoundTouch`, registers it in Add/Remove Programs and adds Start menu shortcuts. It then runs `setup.ps1`.
- `setup.ps1` stops the old version (the node.exe on port 8095), copies old `data\config.json` and `ffmpeg.exe` into `%ProgramData%\MySoundTouch`, adds a LocalSubnet firewall rule for `MySoundTouch.exe`, and registers the "My SoundTouch" task (at startup, SYSTEM, 30 s delay, no time limit). It then starts the task and waits for `/api/addresses`.
- `launcher.js` is what the task runs. It sets `DATA_DIR`, writes the log to `log.txt` (rotated at 2 MB), and restarts the server if it exits.

App changes for this build (in `../app`, version 1.5.1): `GET /api/addresses` and `public/welcome.html` with `public/qrcode.js` (MIT, Kazuhiko Arase).
