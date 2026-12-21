export function mediaPage() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; img-src http: https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Archive image</title>
<style>
:root { color-scheme: light dark; font: 14px system-ui, sans-serif; }
body { margin: 0; height: 100dvh; display: grid; place-items: center; }
img { width: 100%; height: 100%; min-height: 0; object-fit: contain; }
p { padding: .5rem; text-align: center; }
</style>
<script defer src="assets/rich-media.js"></script>
</head><body><img hidden alt=""><p>Image unavailable</p></body></html>`;
}
