"""Data models."""


class Widget:
    name = "widget"

    def render(self):
        return self.name


def make_widget():
    return Widget()
