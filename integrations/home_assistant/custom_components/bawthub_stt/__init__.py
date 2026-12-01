"""BawtHub STT integration."""

from __future__ import annotations

import voluptuous as vol
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.discovery import async_load_platform
from homeassistant.helpers.typing import ConfigType

DOMAIN = "bawthub_stt"

CONF_URL = "url"
CONF_LANGUAGE = "language"
DEFAULT_URL = "ws://localhost:8090/api/asr-streaming"
DEFAULT_LANGUAGE = "en-US"

CONFIG_SCHEMA = vol.Schema(
    {
        DOMAIN: vol.Schema(
            {
                vol.Optional(CONF_URL, default=DEFAULT_URL): cv.string,
                vol.Optional(CONF_LANGUAGE, default=DEFAULT_LANGUAGE): cv.string,
            }
        )
    },
    extra=vol.ALLOW_EXTRA,
)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Set up BawtHub STT by loading a legacy STT platform via discovery."""
    conf = config.get(DOMAIN)
    if not conf:
        return True

    hass.async_create_task(
        async_load_platform(hass, Platform.STT, DOMAIN, conf, config)
    )
    return True
