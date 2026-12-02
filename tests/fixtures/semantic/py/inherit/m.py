class Base:
    def run(self):
        return 1

    def helper(self):
        return self.run()


class Child(Base):
    def run(self):
        return 2


class GrandChild(Child):
    pass


def call(g: GrandChild, b: Base):
    g.run()
    b.run()
    g.helper()
