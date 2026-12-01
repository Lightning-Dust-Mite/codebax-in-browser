value = 1


def outer(value):
    def inner():
        return value

    return inner() + value


class Box:
    value = 3

    def get(self):
        return self.value


def use_global():
    return value


total = outer(2) + use_global() + Box().get()
