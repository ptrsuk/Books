"""Good guesses for the scenes a dramatised or shortened audiobook rewrote.

Where no sentence matches, the two still share their telling words: names,
things, places. Going through both at once, always forwards, and pairing the
stretches that share the most of them says about where one is in the other.
Not sure enough to mark a sentence by, but far nearer than an even spread.
Needs numpy.
"""

from __future__ import annotations

import collections
import math

import numpy

WINDOW = 20  # words
MOST_WINDOWS = 500  # of the book, in one gap
RARE = 6.0  # log of how much rarer than every word: one in 400
ENOUGH = 4.0  # the score from which a pair of stretches counts
JUMP = 4.0  # what leaving out much of the book costs


def _stem(word: str) -> str:
    return word[:6]


def _between(book, heard, weight, b0: int, b1: int, a0: int, a1: int) -> list[tuple[int, int]]:
    step = max(WINDOW, (b1 - b0) // MOST_WINDOWS + 1)
    told = [(a, min(a + 2 * WINDOW, a1)) for a in range(a0, a1, WINDOW)]
    text = [(b, min(b + step + 2 * WINDOW, b1)) for b in range(b0, b1, step)]
    where: dict[str, list[int]] = collections.defaultdict(list)
    for column, (start, end) in enumerate(text):
        for word in set(book[start:end]):
            if weight.get(word, 0) > RARE:
                where[word].append(column)
    score = numpy.zeros((len(told), len(text)))
    for row, (start, end) in enumerate(told):
        for word in set(heard[start:end]):
            for column in where.get(word, ()):
                score[row, column] += weight[word] - RARE + 1

    # The best way through, forwards only; a leap costs more the longer it is.
    columns = numpy.arange(len(text))
    even = max(1.0, len(text) / len(told))
    leap = columns[:, None] - columns[None, :]
    cost = numpy.where(leap >= 0, JUMP * numpy.log1p(numpy.abs(leap - even) / even), 1e9)
    best = score[0] - JUMP * numpy.log1p(columns / even)
    came = []
    for row in range(1, len(told)):
        total = best[None, :] - cost
        came.append(total.argmax(axis=1))
        best = total.max(axis=1) + score[row]
    column = int((best - JUMP * numpy.log1p((len(text) - 1 - columns) / even)).argmax())
    path = [column]
    for back in reversed(came):
        column = int(back[column])
        path.append(column)
    path.reverse()

    found = []
    for row, column in enumerate(path):
        if score[row, column] < ENOUGH:
            continue
        # The place of the most telling word they share.
        said = {word: at for at, word in enumerate(heard[slice(*told[row])], told[row][0])}
        shared = [(weight[word], at, said[word]) for at, word in enumerate(book[slice(*text[column])], text[column][0])
                  if word in said and weight.get(word, 0) > RARE]
        if shared:
            _, at, heard_at = max(shared)
            found.append((at, heard_at))
    return found


def hints(book: list[str], heard: list[str], pairs: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """Likely pairs (book word, heard word) in the gaps between certain ones."""
    book, heard = [_stem(w) for w in book], [_stem(w) for w in heard]
    weight = {word: math.log(len(book) / count) for word, count in collections.Counter(book).items()}
    result: list[tuple[int, int]] = []
    for (b0, a0), (b1, a1) in zip(pairs, pairs[1:]):
        if a1 - a0 < 2 * WINDOW or b1 - b0 < 2 * WINDOW:
            continue
        last = (b0, a0)
        for pair in _between(book, heard, weight, b0 + 1, b1, a0 + 1, a1):
            if pair[0] > last[0] and pair[1] > last[1]:
                result.append(pair)
                last = pair
    return result
