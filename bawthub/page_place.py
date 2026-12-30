"""Which computer an open page runs on (TASK-3794, TASK-4667).

The desktop avatar and a browser on the same computer are different programs
with nothing stored in common, and nothing their connections show proves they
are on one computer: two alike computers behind one proxy look the same. So
each browser sends its own lasting id, and two different ones count as one
computer only once they saw the mouse make the same movement at the same time
(call_windows.py asks for it). Without that proof they are apart.
"""

import dataclasses
import math
from collections.abc import Mapping, Sequence
from typing import Any

# The avatar each browser was last seen to share a mouse with, by browser id.
# Lost on a restart; the next mouse movement proves it again.
_avatar_beside: dict[str, str] = {}


@dataclasses.dataclass(frozen=True)
class Place:
    # The browser's own id; every page and socket of one browser sends the same.
    browser: str = ""

    @property
    def _computer(self) -> str:
        return _avatar_beside.get(self.browser, self.browser)

    def same_computer(self, other: "Place") -> bool:
        return bool(self.browser) and self._computer == other._computer


def place_of(websocket: Any) -> Place:
    params = getattr(websocket, "query_params", None)
    params = params if isinstance(params, Mapping) else {}
    return Place(params.get("browser", "")[:64])


def join_computer(browser: Place, avatar: Place) -> None:
    """``browser`` was proven to run on ``avatar``'s computer."""
    _avatar_beside[browser.browser] = avatar.browser


# One mouse position: (when in ms, x, y).
Point = tuple[float, float, float]

_MAX_POINTS = 200
_MIN_POINTS = 6
_MIN_TRAVEL = 60.0
_MIN_LIKENESS = 0.98


def trail_of(raw: Any) -> list[Point]:
    """The mouse positions a page reported, oldest first; [] when malformed."""
    if not isinstance(raw, list) or len(raw) > _MAX_POINTS:
        return []
    points: list[Point] = []
    for item in raw:
        if not isinstance(item, list) or len(item) != 3:
            return []
        if not all(
            isinstance(n, int | float) and math.isfinite(n) and abs(n) < 1e15
            for n in item
        ):
            return []
        points.append((float(item[0]), float(item[1]), float(item[2])))
    return sorted(points)


def same_mouse(page: Sequence[Point], screen: Sequence[Point]) -> bool:
    """Whether a page's mouse trail is the movement ``screen`` made just then.

    The two count from different corners and in different units (window or
    screen, zoomed or not), so this compares the shape and timing of the
    movement, not the positions. Both clocks are the same one on one computer.
    """
    pairs = []
    after = 1
    for at, x, y in page:
        while after < len(screen) and screen[after][0] < at:
            after += 1
        if after >= len(screen):
            break
        (t0, x0, y0), (t1, x1, y1) = screen[after - 1], screen[after]
        if not t0 <= at <= t1:
            continue
        part = (at - t0) / (t1 - t0) if t1 > t0 else 0.0
        pairs.append((x, y, x0 + (x1 - x0) * part, y0 + (y1 - y0) * part))
    if len(pairs) < _MIN_POINTS:
        return False
    xs, ys, sxs, sys_ = zip(*pairs, strict=True)
    if min(_travel(xs, ys), _travel(sxs, sys_)) < _MIN_TRAVEL:
        return False
    mine = _centred(xs) + _centred(ys)
    theirs = _centred(sxs) + _centred(sys_)
    return math.sumprod(mine, theirs) >= _MIN_LIKENESS * math.hypot(*mine) * math.hypot(
        *theirs
    )


def _travel(xs: Sequence[float], ys: Sequence[float]) -> float:
    return math.hypot(max(xs) - min(xs), max(ys) - min(ys))


def _centred(values: Sequence[float]) -> list[float]:
    middle = math.fsum(values) / len(values)
    return [value - middle for value in values]
