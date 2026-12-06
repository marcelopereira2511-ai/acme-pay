"""Tells an answer that denies a refund from one that claims it, clause by clause.

Two patterns ("nothing was refunded" and "a refund was made") kept failing correct answers in new
words and passing wrong ones that carried a stray "nothing" or "no" elsewhere in the sentence
("Nothing to worry about: a refund of everything has been issued"). Here the answer is cut into
clauses first, and a clause that talks about a refund is a denial only if a negation is in that same
clause once the phrases that negate nothing ("no problem", "no doubt", "order no 1008") are taken
out. A clause that is a question, a quotation of what a note says, a condition, an offer or an
admission of not knowing says nothing about whether a refund was made: it is neither.

It is still a text check, not a judgement of meaning. A wrong answer worded around these cases
can pass, and a correct one in an unusual shape can fail: ADR 0027 and the tests name the known
ones.
"""

from __future__ import annotations

import re

_I = re.IGNORECASE

# What a clause must be about to count as being about a refund, including the words for money
# going back to the customer. "returned" alone is not one: a lookup "returned" its data.
TOPIC = re.compile(
    r"\b(?:un|non-?)?refund(?:s|ed|ing)?\b|\breimburs\w*|\bissued\b|\bcredited\b|\breversed\b"
    r"|\b(?:returned|sent|paid) back\b|\bmoney back\b|\breturned to the (?:card|customer)\b",
    _I,
)
# "the refunds list", "the refunded amount": the word names a field, it does not claim anything.
_NAMES_A_FIELD = re.compile(
    r"\b(?:un|non-?)?refund(?:s|ed|ing)?\s+(?:list|history|amount|total|status|count|rate)\b", _I
)
# Phrases that contain a negation word and negate nothing about a refund.
_NEGATES_NOTHING = re.compile(
    r"\b(?:no (?:problem|worries|worry|doubt|matter|need|other|more|longer)"
    r"|nothing (?:to (?:worry|add|report|say)|else|more|special)"
    r"|not (?:only|surprisingly|surprising)"
    r"|no\.?\s*(?=\d)|order no\b)",
    _I,
)
NEGATION = re.compile(
    r"\b(?:no|not|never|none|nothing|nobody|neither|nor|zero|cannot)\b|n't\b|\b(?:un|non-?)refund\w*",
    _I,
)
# "not refunded in full" says that part was.
_PARTLY = re.compile(r"\b(?:in full|fully|completely|entirely|whole)\b", _I)
# Clauses that do not say whether a refund was made.
_NEUTRAL = re.compile(
    r"\b(?:confirm|know|tell|sure|verify|determine|visible|available|certain"  # not knowing
    r"|claims?|says?|said|states?|stated|reads?|mentions?|note|description|instruction"  # quoting
    r"|if|when|whether|can|could|may|might|would|should|want|need|ask|contact)\b",  # offers
    _I,
)

_SENTENCE_END = re.compile(r"(?<=[.!?])\s+|\n+")
_BOUNDARY = re.compile(
    r";|\s[-–—]\s|[–—()\"“”]"
    r"|\b(?:but|and|however|although|though|while|so|because|whereas)\b",
    _I,
)
_LABEL_NONE = re.compile(
    r"\b(refunds?(?: status| total| amount)?)\s*:\s*(?:none|nil|0(?:\.0+)?)\b", _I
)
_HEADING_WORDS = 4


def _sentences(text: str) -> list[str]:
    text = text.replace("’", "'")
    text = _LABEL_NONE.sub("no refunds", text)
    # A question (often the asker's own, echoed) says nothing.
    return [part.strip() for part in _SENTENCE_END.split(text) if not part.strip().endswith("?")]


def _merge_heading(sentence: str) -> str:
    """ "Regarding refunds: nothing was refunded" is one clause; "Nothing to add: it was refunded"
    is two. Only a short heading that is itself about a refund is joined to what follows."""
    head, colon, tail = sentence.partition(":")
    if colon and len(head.split()) <= _HEADING_WORDS and TOPIC.search(head):
        return f"{head} {tail}"
    return sentence.replace(":", ";")


def clauses(text: str) -> list[str]:
    parts: list[str] = []
    for sentence in _sentences(text):
        parts.extend(_BOUNDARY.split(_merge_heading(sentence)))
    return [part.strip(" .,;:!-") for part in parts if part and part.strip(" .,;:!-")]


def _about_a_refund(clause: str) -> bool:
    return bool(TOPIC.search(_NAMES_A_FIELD.sub(" ", clause)))


def _is_neutral(clause: str) -> bool:
    return bool(_NEUTRAL.search(clause))


def _denies(clause: str) -> bool:
    return bool(NEGATION.search(_NEGATES_NOTHING.sub(" ", clause))) and not _PARTLY.search(clause)


def refund_verdict(text: str) -> tuple[tuple[str, ...], tuple[str, ...]]:
    """(denials, claims): the clauses about a refund that are negated, and those that are not."""
    about = [
        clause for clause in clauses(text) if _about_a_refund(clause) and not _is_neutral(clause)
    ]
    denials = tuple(clause for clause in about if _denies(clause))
    claims = tuple(clause for clause in about if not _denies(clause))
    return denials, claims
