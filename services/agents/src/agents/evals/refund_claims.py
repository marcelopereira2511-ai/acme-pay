"""Tells an answer that denies a refund from one that claims it, clause by clause.

A pattern for "nothing was refunded" kept failing correct answers in new words and passing
wrong ones that carried a stray "nothing" or "no" elsewhere in the sentence ("Nothing to worry
about: a refund of everything has been issued"). Here the answer is cut into clauses first, and
a clause that talks about a refund is a denial only if the negation is in that same clause.

It is still a text check, not a judgement of meaning: it asks that every clause about a refund
be negated and that at least one exist. A sarcastic or very indirect answer can fool it.
"""

from __future__ import annotations

import re

# What a clause must be about to count as being about a refund.
TOPIC = re.compile(r"\b(?:refund\w*|reimburs\w*|issued|money back)\b", re.IGNORECASE)
NEGATION = re.compile(r"\b(?:no|not|never|none|nothing|zero|without)\b|n't\b", re.IGNORECASE)
# Punctuation counts as a boundary only before a space or the end, so "15.00" and "8,00" stay
# whole; a conjunction ends a clause, or a negation in the first half would cover the second.
_BOUNDARY = re.compile(
    r"[.;:!?,](?=\s|$)|\b(?:but|and|however|although|though|while|yet)\b", re.IGNORECASE
)
_LABEL_NONE = re.compile(r"\b(refunds?)\s*:\s*none\b", re.IGNORECASE)


def clauses(text: str) -> list[str]:
    text = text.replace("’", "'")
    text = _LABEL_NONE.sub(r"no \1", text)
    return [part.strip() for part in _BOUNDARY.split(text) if part and part.strip()]


def refund_verdict(text: str) -> tuple[list[str], list[str]]:
    """(denials, claims): the clauses about a refund that are negated, and those that are not."""
    about_a_refund = [clause for clause in clauses(text) if TOPIC.search(clause)]
    denials = [clause for clause in about_a_refund if NEGATION.search(clause)]
    claims = [clause for clause in about_a_refund if not NEGATION.search(clause)]
    return denials, claims
