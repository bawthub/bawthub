import bawthub.openai_realtime_api_events as ora


class MissingServiceAtCapacity(Exception):
    """A service is operating at capacity, but no serious error."""

    def __init__(self, service: str):
        self.service = service
        super().__init__(f"{service} is not available.")


class MissingServiceUnavailable(MissingServiceAtCapacity):
    """A service can't be reached or used right now; it is not merely full."""


class MissingServiceTimeout(Exception):
    """A service timed out."""

    def __init__(self, service: str):
        self.service = service
        super().__init__(f"{service} timed out.")


class WebSocketClosedError(Exception):
    """Remote web socket is closed, let's move on."""


def iter_leaf_exceptions(exc: BaseException):
    """Unwrap nested TaskGroup failures without losing actionable errors."""
    if isinstance(exc, BaseExceptionGroup):
        for child in exc.exceptions:
            yield from iter_leaf_exceptions(child)
    else:
        yield exc


def make_ora_error(type: str, message: str) -> ora.Error:
    details = ora.ErrorDetails(type=type, message=message)
    return ora.Error(error=details)
