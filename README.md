# Veyloglyph

Turn a photo into an animated portrait made of text. It all runs in your browser, so there's no backend, no uploads, no build step and no dependencies.

## Running it

```sh
python3 -m http.server 8080 --bind 127.0.0.1
```

Then open http://127.0.0.1:8080. You need a server because browsers won't load ES modules from `file://`. `npm start` does the same thing.

## What it does

- Works with an uploaded photo (JPEG, PNG, WebP, AVIF, up to 20 MB)
- Sliders for density, exposure and contrast, plus four alphabets and five palettes
- Words mode: type some text and its characters become the alphabet, lightest to darkest by ink
- A framing editor to keep the head in view, with optional eye markers so it can blink
- Drift, pointer interaction, click ripples, pause and replay
- PNG export and a 6 second looping video
- Save and open projects as one JSON file

## Using your own photo

1. Pick or drop an image.
2. Open **Adjust framing & eyes**, draw a box around the whole head, and mark the eyes if you want blinking.
3. Save the framing.

There's no face detection, so a new photo shows the full image with no blinking until you mark the eyes.

For a word portrait, type in the Words box and choose **Your words** as the alphabet. Turn Detail down so the letters are big enough to read. Latin letters, digits and punctuation work best. Words mode goes back to the classic alphabet if fewer than two usable characters are left.

## Controls

| Key / action | What it does |
| --- | --- |
| Space | Pause or resume |
| R | Replay the intro |
| F | Fullscreen |
| Move the pointer | Pushes nearby characters around |
| Click or tap | Ripple |

Shortcuts are ignored while a form control or the framing dialog has focus.

## Tests

```sh
npm test
```

Needs Node 20 or newer. Nothing to install.

## Privacy

The app makes no network requests. Photos only live in memory and are gone on reload. Settings and words are saved in local storage. Project files contain the photo, so treat them like the photo itself.

## Demo image

The bundled demo portrait is a personal photo and isn't under an open license. Swap it out before reusing or redistributing the project.
