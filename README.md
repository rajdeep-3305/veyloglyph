# Veyloglyph

Turn a photo into an animated portrait made of text. It all runs in your browser, so there's no backend, no uploads, no build step and no dependencies.

Live demo: https://rajdeep-3305.github.io/veyloglyph/

<p align="center">
  <video src="assets/demo.mp4" autoplay loop muted playsinline width="880" aria-label="Veyloglyph walkthrough: the portrait forms, switches palettes, then becomes a word portrait">
    <a href="assets/demo.mp4">Watch the Veyloglyph walkthrough (MP4)</a>
  </video>
</p>

## Running it

```sh
python3 -m http.server 8080 --bind 127.0.0.1
```

Then open http://127.0.0.1:8080. You need a server because browsers won't load ES modules from `file://`. `npm start` does the same thing.

## What it does

- Works with an uploaded photo (JPEG, PNG, WebP, AVIF, up to 20 MB) or a live webcam
- Sliders for density, exposure and contrast, plus four alphabets and five palettes
- Words mode: type some text and its characters become the alphabet, lightest to darkest by ink
- Spell mode: the phrase gets tiled across the portrait in reading order, and brightness sets opacity
- A framing editor to keep the head in view, with optional eye markers so it can blink
- Drift, pointer interaction, click ripples, pause and replay
- PNG export (stage, 1:1, 4:5, 9:16 or 16:9, optionally transparent) and 3, 6 or 10 second looping video
- Save and open projects as one JSON file
- Look links: a URL with your style and words in it, but not the photo
- Installable, and works offline

## Using your own photo

1. Hit **Use camera**, or pick or drop an image.
2. Open **Adjust framing & eyes**, draw a box around the whole head, and mark the eyes if you want blinking.
3. Save the framing.

There's no face detection, so a new photo shows the full image with no blinking until you mark the eyes.

For a word portrait, type in the Words box and choose **Your words** or **Spell** as the alphabet. Turn Detail down so the letters are big enough to read. Latin letters, digits and punctuation work best. Characters wider than one cell become spaces in Spell mode, and Words mode goes back to the classic alphabet if fewer than two usable characters are left.

## Controls

| Key / action | What it does |
| --- | --- |
| Space | Pause or resume |
| R | Replay the intro |
| F | Fullscreen |
| ? | Show the shortcuts |
| Move the pointer | Pushes nearby characters around |
| Click or tap | Ripple |

Shortcuts are ignored while a form control or the framing dialog has focus.

## Tests

```sh
npm test
```

Needs Node 20 or newer. Nothing to install.

## Deploying

It's a static site, so pushing to `main` publishes it through GitHub Pages. Bump `CACHE` in `sw.js` whenever the shipped files change, otherwise returning visitors keep the old version.

## Privacy

The app makes no network requests. Photos only live in memory and are gone on reload. Settings, words and export choices are saved in local storage. Project files contain the photo, so treat them like the photo itself. Look links never do.

## Demo image

The bundled demo portrait is a personal photo and isn't under an open license. Swap it out before reusing or redistributing the project.
