"""Geometry of the Broken mark: a speech bubble with a clean diagonal break.

The bubble (a rounded rectangle with a tail at the bottom left) is cut along a slanted line.
The right-hand chip is moved apart from the body and slid a little up the cut, so the bubble
reads as one shape, "broken" cleanly in two. Everything is expressed in a 64-unit grid and
emitted as plain SVG paths (no clip paths), so the mark can be inlined anywhere.
"""
import math

# --- Parameters (64-unit grid) -------------------------------------------------------------
L, R, T, B = 7.0, 57.0, 8.0, 46.0      # bubble body bounds
RAD = 14.0                             # corner radius
TAIL_TIP = (7.0, 57.0)                 # tail point (flush with the left edge)
TAIL_JOIN = 22.0                       # x where the tail meets the bottom edge
CUT_X, CUT_Y = 34.0, 27.0              # a point the cut passes through
CUT_ANGLE = 16.0                       # degrees from vertical (top leans right)
GAP = 4.8                              # width of the break (perpendicular)
SLIDE = 2.6                            # how far the chip slides up along the cut


def f(v):
    s = f"{v:.2f}".rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s


def pieces():
    th = math.radians(CUT_ANGLE)
    tn = math.tan(th)
    # x of the cut line at a given y
    def cut_x(y, shift):
        return CUT_X + tn * (CUT_Y - y) + shift
    d = (GAP / 2) / math.cos(th)       # horizontal offset that gives GAP/2 perpendicular
    xtL, xbL = cut_x(T, -d), cut_x(B, -d)
    xtR, xbR = cut_x(T, d), cut_x(B, d)
    assert L + RAD < xtL and xtR < R - RAD, "cut must cross the straight top edge"
    assert TAIL_JOIN + 2 < xbL and xbR < R - RAD, "cut must cross the straight bottom edge"
    tx, ty = TAIL_TIP
    # Body (left piece, with the tail). Small fillets keep the tail friendly.
    body = (
        f"M{f(xtL)} {f(T)}H{f(L + RAD)}"
        f"A{f(RAD)} {f(RAD)} 0 0 0 {f(L)} {f(T + RAD)}"
        f"V{f(ty - 5)}"
        f"Q{f(tx)} {f(ty)} {f(tx + 4)} {f(ty - 3)}"
        f"L{f(TAIL_JOIN - 3)} {f(B + 1.6)}"
        f"Q{f(TAIL_JOIN)} {f(B)} {f(TAIL_JOIN + 3)} {f(B)}"
        f"H{f(xbL)}Z"
    )
    sx, sy = SLIDE * math.sin(th), -SLIDE * math.cos(th)
    chip = (
        f"M{f(xtR + sx)} {f(T + sy)}H{f(R - RAD + sx)}"
        f"A{f(RAD)} {f(RAD)} 0 0 1 {f(R + sx)} {f(T + RAD + sy)}"
        f"V{f(B - RAD + sy)}"
        f"A{f(RAD)} {f(RAD)} 0 0 1 {f(R - RAD + sx)} {f(B + sy)}"
        f"H{f(xbR + sx)}Z"
    )
    # Bounding box of the whole mark, for centring.
    bbox = (L, T + sy, R + sx, ty)
    return body, chip, bbox


def mark_group(fill_body, fill_chip=None, box=64.0, scale=1.0, cx=None, cy=None):
    """<g> placing the mark centred (optically) in a box×box square at the given scale."""
    body, chip, (x0, y0, x1, y1) = pieces()
    cx = box / 2 if cx is None else cx
    cy = box / 2 if cy is None else cy
    # optical centre: the tail hangs below the body, so centre on the body + a third of the tail
    mx = (x0 + x1) / 2
    my = (y0 + B) / 2 + (y1 - B) / 3
    tx = cx - mx * scale
    ty = cy - my * scale
    return (
        f'<g transform="translate({f(tx)} {f(ty)}) scale({f(scale)})">'
        + (f'<path d="{body}{chip}" fill="{fill_body}"/>' if not fill_chip else
           f'<path d="{body}" fill="{fill_body}"/><path d="{chip}" fill="{fill_chip}"/>')
        + "</g>"
    )


if __name__ == "__main__":
    b, c, bb = pieces()
    print(b)
    print(c)
    print(bb)
