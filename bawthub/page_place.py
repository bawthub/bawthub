"""Which computer an open page runs on (TASK-3794).

The desktop avatar and a browser on the same computer are different programs
with nothing stored in common, so this compares what their connections show:
the system named in the user agent, the client address and the number of
processor threads. A detail either side doesn't know is skipped. Two alike
computers behind one address can't be told apart; the caller then treats them
as one, which only picks which of the two is heard.
"""

import dataclasses
from collections.abc import Mapping
from typing import Any

# First match wins: Android names Linux too, and iPhones name Mac OS X.
_SYSTEMS = ("Android", "iPhone", "iPad", "Windows", "CrOS", "Mac", "Linux")


@dataclasses.dataclass(frozen=True)
class Place:
    system: str = ""
    address: str = ""
    cores: str = ""

    def same_computer(self, other: "Place") -> bool:
        return all(
            not mine or not theirs or mine == theirs
            for mine, theirs in (
                (self.system, other.system),
                (self.address, other.address),
                (self.cores, other.cores),
            )
        )


def place_of(websocket: Any) -> Place:
    headers = getattr(websocket, "headers", None)
    headers = headers if isinstance(headers, Mapping) else {}
    params = getattr(websocket, "query_params", None)
    params = params if isinstance(params, Mapping) else {}
    agent = headers.get("user-agent", "")
    forwarded = headers.get("x-forwarded-for", "").split(",")[0].strip()
    cores = params.get("cores", "")
    return Place(
        system=next((name for name in _SYSTEMS if name in agent), ""),
        address=forwarded or getattr(getattr(websocket, "client", None), "host", ""),
        cores=cores if cores.isdigit() else "",
    )
