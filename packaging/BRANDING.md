# Uno's mark

The editable original is [uno-mark.svg](uno-mark.svg). The shape is a U with a conversation tail; the small amber dot is part of the logo, not a status indicator.

Install Inkscape and Pillow to regenerate the shipping assets:

```sh
python3 packaging/make-icon.py
python3 packaging/make-icon.py --check
python3 packaging/check-icon.py
```

The renderer feeds the Windows resource and shortcut ICO, the tray/title-bar RGBA buffers, both installer variants, the embedded app, and the GitHub Pages/README images. Windows consumes nine sizes from 16 to 256 pixels. The smaller uncompressed frames carry 32-bit color plus the required padded transparency masks; the 256-pixel frame uses PNG. The existing native Windows workflow separately checks icon extraction from the built shell and installed shortcut.

To refresh the fictional screenshots used by the README and product site, serve `web/static` locally and run `node test/ui/site-screenshots.js http://127.0.0.1:8665/` against that server. The screenshot fixture supplies its own demo chats, avatars and Vault data; no Telegram sign-in is needed.
