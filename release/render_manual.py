#!/usr/bin/env python3
"""Render docs/V2-SPEC.md as the frozen plain-text v2 manual (release/manual/v2.txt).

Usage: python3 release/render_manual.py docs/V2-SPEC.md > release/manual/v2.txt

Deterministic transform (stdlib only, no locale or time dependence):
- [text](url)        -> text url
- # / ## header      -> HEADER IN CAPS, underlined with '=' of the same length
- ### header         -> header text, underlined with '-' of the same length
- **bold**           -> bold (markers removed)
- tables             -> fixed-width columns, separator row rendered as dashes
- ``` code fences    -> fence lines dropped, code indented 4 spaces
Every other line is copied unchanged. Output is UTF-8 with LF line endings and one trailing newline.
"""
import re
import sys
import unicodedata

LINK = re.compile(r"\[([^\]]+)\]\(([^)\s]+)\)")
BOLD = re.compile(r"\*\*(.+?)\*\*")
SEP_CELL = re.compile(r"^:?-{3,}:?$")


def inline(s: str) -> str:
    s = LINK.sub(lambda m: f"{m.group(1)} {m.group(2)}", s)
    return BOLD.sub(r"\1", s)


def width(s: str) -> int:
    # East Asian wide/fullwidth chars take two columns; everything in the spec is narrow.
    return sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in s)


def split_row(line: str) -> list[str]:
    body = line.strip()
    if body.startswith("|"):
        body = body[1:]
    if body.endswith("|"):
        body = body[:-1]
    return [c.strip() for c in body.split("|")]


def render_table(rows: list[str]) -> list[str]:
    cells = [split_row(r) for r in rows]
    is_sep = [all(SEP_CELL.match(c) for c in r) for r in cells]
    cells = [[inline(c) for c in r] for r in cells]
    ncol = max(len(r) for r in cells)
    for r in cells:
        r.extend([""] * (ncol - len(r)))
    widths = [0] * ncol
    for r, sep in zip(cells, is_sep):
        if not sep:
            for i, c in enumerate(r):
                widths[i] = max(widths[i], width(c))
    out = []
    for r, sep in zip(cells, is_sep):
        if sep:
            out.append("  ".join("-" * w for w in widths).rstrip())
        else:
            out.append("  ".join(c + " " * (widths[i] - width(c)) for i, c in enumerate(r)).rstrip())
    return out


def render(md: str) -> str:
    lines = md.replace("\r\n", "\n").split("\n")
    out: list[str] = []
    i = 0
    in_code = False
    while i < len(lines):
        line = lines[i]
        if line.strip().startswith("```"):
            in_code = not in_code
            i += 1
            continue
        if in_code:
            out.append(("    " + line).rstrip())
            i += 1
            continue
        if line.lstrip().startswith("|"):
            block = []
            while i < len(lines) and lines[i].lstrip().startswith("|"):
                block.append(lines[i])
                i += 1
            out.extend(render_table(block))
            continue
        m = re.match(r"^(#{1,6})\s+(.*?)\s*#*\s*$", line)
        if m:
            level, text = len(m.group(1)), inline(m.group(2))
            if level <= 2:
                text = text.upper()
                out.extend([text, "=" * width(text)])
            else:
                out.extend([text, "-" * width(text)])
            i += 1
            continue
        out.append(inline(line).rstrip())
        i += 1
    return "\n".join(out).rstrip("\n") + "\n"


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit("usage: render_manual.py <spec.md>")
    with open(sys.argv[1], encoding="utf-8") as f:
        text = render(f.read())
    sys.stdout.buffer.write(text.encode("utf-8"))


if __name__ == "__main__":
    main()
