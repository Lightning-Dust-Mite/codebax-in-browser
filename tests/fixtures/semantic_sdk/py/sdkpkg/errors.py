"""Exception hierarchy of the synthetic SDK."""


class SdkError(Exception):
    """Base of every SDK error."""


class ApiError(SdkError):
    def __init__(self, status):
        super().__init__(f"api error {status}")
        self.status = status


class RateLimitError(ApiError):
    pass


class TimeoutErr(SdkError):
    pass
