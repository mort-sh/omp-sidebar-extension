# Third-party notices

## claude-code-filetree

- Project: claude-code-filetree (data-goblin/claude-code-filetree)
- URL: https://github.com/data-goblin/claude-code-filetree
- Version: 0.2.26, plus behaviour from 0.8.3 (column header row and its sort, column grid, folder dates and their
  `find`/`stat` scan, auto-collapse, split preview, header button order) and from 0.10.1 (the `dates`, `clock` and
  `ageStyle` formats, the right column button's cycle and `e`, the `loc` and `files` columns and their `find`/`grep`
  scans, `long`, the `z` folder jump list)
- Used in: `src/paths.ts`, `src/tree.ts`, `src/loc.ts`, `src/jump.ts`, `src/icons.ts`, `src/shell.ts`, `src/open.ts` and
  the matching tests are ported from this project; `src/controller.ts`, `src/view.ts` and `src/constants.ts` follow
  its behaviour.

```
MIT License

Copyright (c) 2026 Kurt Buhler

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Nerd Fonts Symbols Only

- Project: Nerd Fonts (ryanoasis/nerd-fonts)
- URL: https://github.com/ryanoasis/nerd-fonts
- Version: v3.5.1, release asset `NerdFontsSymbolsOnly.tar.xz`, file `SymbolsNerdFontMono-Regular.ttf`
  (sha256 `fe471e538392f51910faab985fa8e192a39dd3426125edd15b71b3680df0e749`)
- Used in: `scripts/nerd-glyphs.json` holds the outlines of the icons `src/` uses, extracted from that font by
  `scripts/extract-nerd-glyphs.ts`; `scripts/term-svg.ts` draws them as SVG paths in `docs/images/*.svg` for
  `scripts/screenshots.ts`. The font itself is not included. The pane prints the codepoints only; the user's terminal
  font draws them.

Nerd Fonts patches icons from several projects into the font. The extracted outlines come from these sets, under their
own licences. Licences are from Nerd Fonts' [`license-audit.md`](https://github.com/ryanoasis/nerd-fonts/blob/v3.5.1/license-audit.md)
and codepoint ranges from the headers of [`bin/scripts/lib/i_*.sh`](https://github.com/ryanoasis/nerd-fonts/tree/v3.5.1/bin/scripts/lib),
both at tag v3.5.1.

| Icon set | Codepoints (`i_*.sh`) | Licence | In the pictures |
|---|---|---|---|
| [Material Design Icons](https://github.com/Templarian/MaterialDesign) | `U+F0001`–`U+F1AF0` (`i_md.sh`) | Apache 2.0 | yes |
| [Octicons](https://github.com/primer/octicons) | `U+2665`–`U+F533` with gaps (`i_oct.sh`) | MIT | yes |
| [Font Awesome](https://github.com/FortAwesome/Font-Awesome) | `U+ED00`–`U+F2FF` with gaps (`i_fa.sh`) | CC BY 4.0 | yes |
| [Codicons](https://github.com/microsoft/vscode-codicons) | `U+EA60`–`U+EC84` with gaps (`i_cod.sh`) | CC BY 4.0 | yes |
| Seti-UI + Custom ([Seti-UI](https://github.com/jesseweed/seti-ui), modified) | `U+E5FA`–`U+E6BB` (`i_seti.sh`) | MIT | yes |
| [Devicons](https://github.com/vorillaz/devicons) | `U+E700`–`U+E958` (`i_dev.sh`) | MIT | no (outlines only) |
| [Font Logos](https://github.com/Lukas-W/font-logos) | `U+F300`–`U+F385` (`i_logos.sh`) | The Unlicense (`license-audit.md` says "Unlicensed") | no (outlines only) |

```
The MIT License (MIT)

Copyright (c) 2014 Ryan L McIntyre

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Icon sets in `scripts/nerd-glyphs.json`

`scripts/nerd-glyphs.json` holds outlines from all seven sets above (43 Material Design Icons, 22 Seti-UI, 9 Octicons,
7 Devicons, 4 Codicons, 3 Font Awesome, 1 Font Logos; sets assigned from the `i_*.sh` codepoint lists at v3.5.1). The
copyright lines below are copied from each project's licence file, fetched on 2026-12-09 from the URL given.

#### Material Design Icons

- Licence file: https://github.com/Templarian/MaterialDesign/blob/master/LICENSE (Pictogrammers Free License)
- The icons are distributed under the Apache License, Version 2.0: https://www.apache.org/licenses/LICENSE-2.0.
  The licence file names no individual copyright holder; its notice reads:

```
Pictogrammers Free License
--------------------------

This icon collection is released as free, open source, and GPL friendly by
the [Pictogrammers](http://pictogrammers.com/) icon group. You may use it
for commercial projects, open source projects, or anything really.

# Icons: Apache 2.0 (https://www.apache.org/licenses/LICENSE-2.0)
Some of the icons are redistributed under the Apache 2.0 license. All other
icons are either redistributed under their respective licenses or are
distributed under the Apache 2.0 license.
```

The project publishes no `NOTICE` file (https://raw.githubusercontent.com/Templarian/MaterialDesign/master/NOTICE
returns 404). The outlines here are converted to SVG path data and rescaled; they are otherwise unmodified.

#### Font Awesome Free

- Licence file: https://github.com/FortAwesome/Font-Awesome/blob/6.x/LICENSE.txt
- Icons: Creative Commons Attribution 4.0 International, https://creativecommons.org/licenses/by/4.0/
- Attribution: Font Awesome Free by Fonticons, Inc. (https://fontawesome.com), "Copyright (c) 2024 Fonticons, Inc."
  in that file. Changes: outlines taken from the Nerd Fonts build, converted to SVG path data and rescaled.

#### Codicons

- Licence file: https://github.com/microsoft/vscode-codicons/blob/main/LICENSE (Creative Commons Attribution 4.0
  International, https://creativecommons.org/licenses/by/4.0/legalcode)
- Attribution: Codicons by Microsoft Corporation and contributors
  (https://github.com/microsoft/vscode-codicons/blob/main/README.md, "Microsoft and any contributors grant you a
  license … under the Creative Commons Attribution 4.0 International Public License"). The licence file itself names
  no copyright line. Changes: as for Font Awesome.

#### Font Logos

- Licence file: https://github.com/Lukas-W/font-logos/blob/master/LICENSE: The Unlicense (public domain dedication),
  https://unlicense.org. No attribution is required; listed for completeness.

#### Octicons, Seti-UI and Devicons (MIT)

- Octicons: https://github.com/primer/octicons/blob/main/LICENSE, "Copyright (c) 2026 GitHub Inc."
- Seti-UI: https://github.com/jesseweed/seti-ui/blob/master/LICENSE.md, "Copyright (c) 2014 Jesse Weed". Nerd Fonts
  ships a modified Seti-UI set ("Original Source (Seti-UI but modified)" in `license-audit.md`).
- Devicons: https://github.com/vorillaz/devicons/blob/main/LICENSE (MIT). That file has no copyright line, so none is
  reproduced here; see the file for the project's own notice.

Each is under the MIT License, whose permission notice is:

```
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
