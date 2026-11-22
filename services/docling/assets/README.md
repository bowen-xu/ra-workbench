# Docling menu bar logo

The approved A variant derives from `apps/web/src/assets/logo.svg`: keep the
seal-script 研 glyph, remove the separate outline, and cut the glyph out of a
rounded square. The cutouts and surrounding canvas are transparent, not white.
macOS uses the PNG as a template image and supplies the foreground color.

`menu-bar-logo.svg` is the editable source. `menu-bar-logo.png` is its 72×72 RGBA
export, embedded in the daemon executable. The native status item displays it
at 18 points; no external asset lookup is required at runtime. The main desktop
application icon is unchanged.

Regenerate the committed PNG from the SVG with the repository's approved SVG
renderer (or another deterministic SVG-to-PNG tool) at 72×72 pixels, preserving
RGBA transparency, then replace the asset:

```sh
# Example with a locally installed renderer:
rsvg-convert -w 72 -h 72 -o services/docling/assets/menu-bar-logo.png \
  services/docling/assets/menu-bar-logo.svg
```
