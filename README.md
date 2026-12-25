# My SoundTouch

Control your Bose SoundTouch speaker from your phone, over your home Wi-Fi, without the Bose app or Bose's cloud.

Bose's SoundTouch cloud service has ended, but the speakers still accept commands over the home network. My SoundTouch is a small program that runs on a computer in your home and gives you a phone app for the speaker.

> Not made by or affiliated with Bose. SoundTouch is a trademark of Bose Corporation. Tested on a SoundTouch 30; other SoundTouch models use the same interface and should work too.

## What it does

- Volume, mute, play/pause, skip and power
- Shows what's playing, updated live (including the song title on most radio stations)
- **Six preset buttons:** tap to play, hold to change. The 1–6 buttons on the speaker and remote play them too.
- Search and play thousands of internet radio stations (from the free [Radio Browser](https://www.radio-browser.info) directory)
- Play your own music from folders on the computer (albums, folders, shuffle, next/previous, cover art)
- Switch to AUX or Bluetooth
- Finds your speaker automatically, lets you rename it, adjust bass, and switch between speakers if you have more than one

**How it works:** the program runs on a computer that stays on (a desktop PC, a media server or a NAS). It talks to the speaker and serves the app to your phone's browser. Nothing leaves your home except radio searches and the radio streams themselves.

---

## Install on Windows (easiest)

1. Go to the [**Releases page**](../../releases/latest) and download **`MySoundTouch-Setup.exe`**.
2. Double-click it on a PC that stays on and is on the same network as the speaker.
3. Windows will warn you, because the installer isn't code-signed:
   - If you see **"Windows protected your PC"**, click **More info**, then **Run anyway**.
   - Click **Yes** when Windows asks for permission.
4. Click **Next**, wait about 20 seconds while it installs and starts, then click **Finish**.
5. A page opens showing the phone address and a **QR code**. Scan it with your phone, or type the address into Chrome on your phone.

That's it. It runs in the background with no window, starts by itself about 30 seconds after the PC turns on (even if nobody logs in), and restarts itself if it ever crashes. It includes its own copy of Node.js, so nothing else needs installing.

### Add it to your phone's home screen

On Android, in Chrome, tap the **⋮** menu and choose **Add to Home screen**. On iPhone, in Safari, tap **Share → Add to Home Screen**. You now have a My SoundTouch icon like any other app.

### Start menu shortcuts

- **My SoundTouch** opens the app on the PC.
- **Phone setup (QR code)** shows the address and QR code page again.
- **Restart My SoundTouch** helps if something seems stuck.
- **Presets, settings and log** opens `C:\ProgramData\MySoundTouch`.

### Uninstalling

**Settings → Apps → Installed apps → My SoundTouch → Uninstall.** This removes the program, the startup task, the firewall rule and the Start menu folder. It asks whether to delete your presets and settings too (the default keeps them).

---

## Using the app

- **Presets:** tap a preset to play it. **Hold** a preset to save what's playing now, find a station for it, rename it or clear it. In the Radio tab, tap the ☆ next to any station to save it to a preset.
- **Speaker buttons:** with "Use the 1–6 buttons on the speaker…" switched on in Settings, pressing 1–6 on the speaker or remote plays the app's presets. This needs the computer to be on.
- **Old presets:** Settings → "Copy the speaker's old presets into empty slots" brings across what was saved on the speaker. Ones that relied on Bose's cloud (for example old TuneIn presets) may no longer play; replace them with a station from the Radio tab.
- **Default country:** set it in Settings so the Radio tab opens with popular stations from your country.

### Your own music

Open **Settings → My music folders** and add the folder where your music is kept on the computer (for example `D:\Music`). Then use the **Music** tab to browse, search, play an album or folder, or shuffle.

- MP3, M4A/AAC, FLAC, WAV and OGG files are listed. MP3 and AAC play most reliably on SoundTouch.
- Cover art comes from `folder.jpg`/`cover.jpg` in the album folder, or the picture inside the MP3.
- Network drives need the full path such as `\\NAS\Music` (mapped drive letters like `Z:` aren't visible to the background service).

### Optional: ffmpeg for more stations

A few stations only offer "HLS" streams, marked **HLS** in the search results. The speaker can't play those directly, but the app can convert them if ffmpeg is available:

1. Download a Windows build from **https://www.gyan.dev/ffmpeg/builds/** (the "release essentials" zip).
2. Open the zip, go into its `bin` folder and copy **`ffmpeg.exe`** into `C:\ProgramData\MySoundTouch`.
3. Use **Restart My SoundTouch** from the Start menu.

Settings in the app tells you whether ffmpeg was found.

### Recommended: fixed addresses

In your router's settings, give the computer and the speaker a **reserved / static IP address** (often called "DHCP reservation"). Then the home-screen icon keeps working after the router restarts.

---

## Troubleshooting

| Problem | Try this |
| --- | --- |
| The page after Finish says it can't connect | Wait 10 seconds and refresh. If it still doesn't load, open **Presets, settings and log** and look at `log.txt`. |
| Phone can't open the address | Check the phone is on home Wi-Fi, not mobile data. Try the other addresses listed on the QR page. In Windows, make sure your network is set to **Private** (Settings → Network & internet → your connection). |
| App says "Speaker not responding" | Check the speaker is plugged in and on Wi-Fi. If its IP address changed, add it again in Settings (and set up a fixed address, above). |
| A station won't play | Try another listing of the same station in the search results (there are often several), preferably one without the HLS tag. |
| The app stopped working after about three days, and restarting the computer fixes it | You're on an older version (before 1.5.1), where Windows stops the background task after three days. Download and install the [latest version](../../releases/latest) over the top; your presets and settings are kept. If you set it up by hand with `install-windows-autostart.bat`, run the newest copy of that file once instead. |
| Something else | Look at `log.txt` in `C:\ProgramData\MySoundTouch`, and [open an issue](../../issues) describing what happened. |

---

## Other computers (Mac, Linux, NAS)

You need [Node.js](https://nodejs.org) 22 or newer. Download this repository (green **Code** button → **Download ZIP**) and open the `app` folder.

- **Mac:** in Terminal, from the `app` folder, run `sh scripts/install-mac-launchagent.sh`.
- **Linux:** `sudo sh scripts/install-linux-service.sh`.
- **NAS / Docker (Linux hosts):** `docker compose up -d --build` (uses host networking so it can find the speaker; ffmpeg is included).
- **Windows without the installer:** double-click `start-windows.bat` to try it, then `install-windows-autostart.bat` to start it automatically.
- **By hand anywhere:** `node server.js`. Options: `PORT` (default 8095), `SPEAKER_IP` (skip auto-discovery), `DATA_DIR`.

The program prints the address to open on your phone.

## Notes and limits

- **Home screen app:** because the app is served over plain `http` on your home network, Android adds it as a shortcut that opens in Chrome rather than as a full-screen installed app. Everything works the same.
- **Radio playback** uses the speaker's built-in DLNA player, which keeps working after Bose's cloud shutdown. Streams go through the computer so that HTTPS stations, playlist links and song titles work.
- **Not included yet:** Spotify and multi-room grouping.

## For developers

No dependencies; Node 22+ only. See [`app/README.md`](app/README.md) for how the code is laid out, and [`windows-installer/BUILDING.md`](windows-installer/BUILDING.md) to build the Windows installer.

## Licence

MIT. See [LICENSE](LICENSE). Includes the QR Code Generator by Kazuhiko Arase (MIT). The Windows installer bundles Node.js (MIT).
