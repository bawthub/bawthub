#!/bin/sh
# The backend targets Python 3.12; current Home Assistant requires Python 3.14.
# Keep both strict checks in the pre-push stage without fabricating HA stubs.
set -eu
cd "$(git rev-parse --show-toplevel)"
exec uvx --python 3.14 --from pyright==1.1.409 \
    --with homeassistant==2026.10.2 \
    --with voluptuous --with msgpack --with numpy --with websockets \
    pyright --project pyright-homeassistant.json
