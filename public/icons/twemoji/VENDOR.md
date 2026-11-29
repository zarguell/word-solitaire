# Twemoji (vendored corpus)

- Source: https://github.com/jdecked/twemoji
- Commit: b6b55fef1e8636b540a6d016a4729ca8cdf2e60b (2026-06-01)
- Graphics: Twemoji, licensed under CC-BY 4.0. Copyright 2020 Twitter, Inc and other contributors.
- No changes were made to the SVGs. See `LICENSE-GRAPHICS`.
- Only the SVGs named in `public/js/icons.js` are kept (one per mapped word, named by Unicode code
  point). The rest of the corpus was removed: it was 3,619 files and around 9 MB that no card ever
  loaded. To add an icon, drop the SVG in here and add the mapping; the full upstream corpus is at
  the source above.
