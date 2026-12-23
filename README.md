<p align="center"><img src="image/banner.jpg" width="100%" alt="Shiori RPC: show the visual novel you're reading on your Discord profile"></p>

<p align="center">
  <a href="https://github.com/lennmoe/shiori/releases/latest"><img src="https://img.shields.io/github/v/release/lennmoe/shiori?style=for-the-badge&label=Download&color=5865F2" alt="Download"></a>
  <a href="https://shioridocs.vercel.app/"><img src="https://img.shields.io/badge/Docs-read-2B2D31?style=for-the-badge" alt="Documentation"></a>
  <a href="https://discord.gg/cDTUQFq4Hn"><img src="https://img.shields.io/badge/Discord-join-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Discord"></a>
</p>

<p align="center">
  <a href="https://github.com/lennmoe/shiori/releases"><img src="https://img.shields.io/github/downloads/lennmoe/shiori/total?color=3BA55D" alt="Release downloads"></a>
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4?logo=windows" alt="Windows 10 and 11">
  <img src="image/languages.svg" alt="14 languages">
</p>

<p align="center">
  Shiori RPC shows the visual novel you're reading on your Discord profile, and keeps track of everything you read.<br>
  It reads the game's window, so most engines work with <b>no setup</b>.
</p>

<p align="center"><img src="image/now-reading.png" width="100%" alt="Now reading: Sanoba Witch, Nene Route, with the Discord preview"></p>

## Highlights

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="image/presence.png" width="100%" alt="The presence builder with a live Discord preview">
      <h3>Your Discord status, your way</h3>
      Title, route, time read and cover, with a privacy level per VN. Or build your own status line by line, with a live preview.
    </td>
    <td width="50%" valign="top">
      <img src="image/library.png" width="100%" alt="Library with collections and the reading calendar">
      <h3>Every hour you read</h3>
      A Library of every VN with time read, a reading calendar, streaks, collections, and your own start and finish dates.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="image/for-you.png" width="100%" alt="For you: recommendations based on the VNs you liked">
      <h3>What to read next</h3>
      <b>For you</b> suggests VNs from the ones you rated highly: same tags, studios, writers and voice actors.
    </td>
    <td width="50%" valign="top">
      <img src="image/image-editor.png" width="100%" alt="The image editor with a meme caption">
      <h3>Screenshots, clips and memes</h3>
      One key for a screenshot, another for a clip. Then crop, blur a spoiler, add a caption and export a GIF ready for Discord.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="image/share.png" width="100%" alt="My week in visual novels">
      <h3>Share your reading</h3>
      “My week / month in visual novels” as an image for Discord, and your year in VNs on <a href="https://shiori.maia.moe/wrapped">VN Wrapped</a>.
    </td>
    <td width="50%" valign="top">
      <img src="image/mascot.png" width="100%" alt="A desktop mascot over a game">
      <h3>Desktop mascots</h3>
      Characters who talk about what you read. Make your own from VN sprites with <a href="https://github.com/lennmoe/mascot-maker">Mascot Maker</a>.
    </td>
  </tr>
</table>

## Get started

1. **Download** the `…_setup.exe` from the [latest release](https://github.com/lennmoe/shiori/releases/latest) and run it. No admin rights needed. Prefer no install? Take the other `.exe`, it runs from any folder.
2. **Open Discord** (the desktop app), with *Settings → Activity Privacy → Share your detected activities* on.
3. **Start a VN.** That's it: it shows up on your profile.

The app updates itself. Full guide: [Install](https://shioridocs.vercel.app/install/) · [Troubleshooting](https://shioridocs.vercel.app/troubleshooting/)


## Linux (experimental)

Built and tested on KDE Plasma Wayland

### Requirements
- `ffmpeg`, `wl-clipboard`, `gpu-screen-recorder`
- `spectacle` (KDE) or another screenshot tool like `grim`, `gnome-screenshot`, `maim`

### Global Shortcuts
Keys are set in KDE under `System Settings` -> `Shortcuts` find `Shiori RPC`

### Known Issues
- Mascots may crash the app
- Video thumbnails and in-app clip playback are missing
- Clip editor is missing

#### Todos
- Sync user defined keybinds via system settings to store.settings
- Improve settings page (add codec, quality etc.. in the recording tab)

<details>
<summary><b>Development on Linux and common issues</b></summary>

##### Required packages

Debian/Ubuntu:
```bash
sudo apt install libwebkit2gtk-4.1-dev gtk+3-devel libayatana-appindicator-glib xdotool-devel openssl-devel librsvg-devel
```

Void:
```bash
sudo xbps-install libwebkit2gtk41-devel gtk+3-devel libayatana-appindicator-devel librsvg-devel xdotool-devel openssl-devel
```

If the window crashes on startup (common on Wayland), try:

```bash
WEBKIT_DISABLE_DMABUF_RENDERER=1 npm run dev
# or run through XWayland:
GDK_BACKEND=x11 WEBKIT_DISABLE_DMABUF_RENDERER=1 npm run dev
```

If the window crashes because you enabled mascots, go to app data path and in `config.yaml` disable mascots by `mascot_enabled: false`

App data is stored in:
```
~/.local/share/moe.lenn.shiori/
```
</details>

## Everything it does

| | |
|---|---|
| **Discord** | Chapter, route or ending read from the window title · original or romanized title · privacy per VN · NSFW covers stay hidden unless you allow them |
| **Reading** | Time per VN and per day · calendar and streaks · progress against the VNDB length · collections · status, rating and dates |
| **VNDB** | List sync · Load from VNDB · random pick from your wishlist · recommendations from the VNs you liked |
| **Capture** | Screenshots and clips of the game window · instant replay · editor: crop, blur, captions, GIF, WebP, MP3 · size limit for Discord |
| **Online** | Cloud backup · public profile and feed on [shiori.maia.moe](https://shiori.maia.moe) · VN Wrapped |
| **Make it yours** | 16 themes or your own colors · background image · desktop mascots · 14 languages |

<details>
<summary><b>More screenshots</b></summary>

<br>

**A VN's page**: time read, progress, status, dates, privacy and collections.

<img src="image/vn-page.png" width="100%" alt="A VN's page">

**Screenshots**, by VN or by date.

<img src="image/gallery.png" width="100%" alt="Screenshot gallery">

**Characters**, straight from VNDB.

<img src="image/characters.png" width="100%" alt="The characters of Sanoba Witch">

**Themes** and **background image**.

<img src="image/themes.png" width="100%" alt="The library in six themes">

**Settings**, in your language.

<img src="image/settings.png" width="100%" alt="Settings">

</details>

## Your data

Everything stays on your PC in `%APPDATA%\moe.lenn.shiori\`, one file per VN, easy to back up. Nothing goes online unless you sign in, and even then your profile stays private until you turn on **Public profile**. See [Your data & backups](https://shioridocs.vercel.app/data/).

## Community

Questions, bug reports and ideas: join the **[Discord server](https://discord.gg/cDTUQFq4Hn)** or [open an issue](https://github.com/lennmoe/shiori/issues). Want Shiori in your language? Each language is one file in `ui/locales/`, see [Translate it](https://shioridocs.vercel.app/community/).

<details>
<summary><b>For developers</b></summary>

<br>

Rust with [Tauri](https://tauri.app), and plain HTML, CSS and JavaScript for the interface (no build step). Needs [Rust](https://rustup.rs), the MSVC build tools and Node.js on Windows 10 or 11.

```
npm install
npm run dev      # run it
npm run build    # shiori.exe and the installer
npm test         # interface tests
cd src-tauri && cargo test
```

More in [Run from source](https://shioridocs.vercel.app/from-source/).

</details>

## Translations

Shiori speaks 14 languages, thanks to:

| Language | Translated by |
|---|---|
| <img src="ui/assets/flags/GB.png" width="20" alt=""> **English** | [lennmoe](https://github.com/lennmoe) |
| <img src="ui/assets/flags/FR.png" width="20" alt=""> **Français** French | [lennmoe](https://github.com/lennmoe) |
| <img src="ui/assets/flags/JP.png" width="20" alt=""> **日本語** Japanese | Needs improvement |
| <img src="ui/assets/flags/BR.png" width="20" alt=""> **Português** Portuguese | Needs improvement |
| <img src="ui/assets/flags/RU.png" width="20" alt=""> **Русский** Russian | Needs improvement |
| <img src="ui/assets/flags/ES.png" width="20" alt=""> **Español** Spanish | [Mayzkl](https://github.com/Mayzkl) |
| <img src="ui/assets/flags/VN.png" width="20" alt=""> **Tiếng Việt** Vietnamese | [kinne-luu](https://github.com/kinne-luu) |
| <img src="ui/assets/flags/KR.png" width="20" alt=""> **한국어** Korean | [Fleta](https://github.com/Fleta) |
| <img src="ui/assets/flags/ID.png" width="20" alt=""> **Bahasa Indonesia** Indonesian | [Raniiiiiiiii](https://github.com/Raniiiiiiiii) |
| <img src="ui/assets/flags/DE.png" width="20" alt=""> **Deutsch** German | [SnowSoldier03](https://github.com/SnowSoldier03) |
| <img src="ui/assets/flags/TR.png" width="20" alt=""> **Türkçe** Turkish | [ntrop6](https://github.com/ntrop6) |
| <img src="ui/assets/flags/TW.png" width="20" alt=""> **繁體中文** Traditional Chinese | [peter910820](https://github.com/peter910820) |
| <img src="ui/assets/flags/HK.png" width="20" alt=""> **繁體中文（香港）** Traditional Chinese (Hong Kong) | [PoloTheFirst](https://github.com/PoloTheFirst) |
| <img src="ui/assets/flags/CN.png" width="20" alt=""> **简体中文** Simplified Chinese | [PoloTheFirst](https://github.com/PoloTheFirst) |

Want to add or fix a language? Edit the file in [`ui/locales`](ui/locales) and open a pull request.

## Credits

- Data from [VNDB](https://vndb.org)
- Flags from [osu-resources](https://github.com/ppy/osu-resources) by ppy ([CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/))
- AI cutouts with [anime-seg](https://github.com/SkyTNT/anime-segmentation) and [ONNX Runtime](https://github.com/microsoft/onnxruntime)
- Walkthrough translations by Google Translate
