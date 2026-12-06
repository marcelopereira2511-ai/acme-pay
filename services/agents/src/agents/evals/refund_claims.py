"""Tells an answer that denies a refund from one that claims it, clause by clause.

Two patterns ("nothing was refunded" and "a refund was made") kept failing correct answers in new
words and passing wrong ones that carried a stray "nothing" or "no" elsewhere in the sentence
("Nothing to worry about: a refund of everything has been issued"). Here the answer is cut into
clauses first, and a clause that talks about a refund is a denial only if a negation is in that same
clause once the phrases that negate nothing ("no problem", "with no delay", "order no 1008") are
taken out. A clause that is a question, opens by quoting a note, is an offer or a condition, or
admits not knowing says nothing about whether a refund was made: it is neither.

It is still a text check, not a judgement of meaning, and two independent reviews each found a new
family of answers it scores wrongly. The tests hold every shape found so far, and the known limits
are tests too, so that changing one is a decision. Read the answers of a real run before trusting a
score (ADR 0027).
"""

from __future__ import annotations

import re

_I = re.IGNORECASE

# What a clause must be about to count as being about a refund, including the words for money going
# back to the customer. "issued" counts only after a word that makes it a refund ("a receipt was
# issued" is not one), and "credited" only for the customer or the card (a ledger is credited too).
TOPIC = re.compile(
    r"\b(?:un|non-?)?refund(?:s|ed|ing)?\b|\breimburs\w*|\breversed\b|\bmoney back\b"
    r"|\b(?:returned|sent|paid) back\b|\breturned to the (?:card|customer)\b|\brepaid\b"
    r"|\bmoney\b(?:\s+\S+){0,3}?\s+returned\b"
    r"|\b(?:refunds?|refunded|everything|amount|money|one|it|payment|full|none|nothing)\b"
    r"(?:\s+\S+){0,3}?\s+issued\b"
    r"|\bcustomer\b[^.]{0,20}\bcredited\b|\bcredited\b[^.]{0,30}\b(?:customer|card)\b",
    _I,
)
# "the refunds list", "the refunded amount": the word names a field, it does not claim anything.
_NAMES_A_FIELD = re.compile(
    r"\b(?:un|non-?)?refund(?:s|ed|ing)?\s+(?:list|history|amount|total|status|count|rate)\b", _I
)
# Phrases that contain a negation word and negate nothing about a refund.
_NEGATES_NOTHING = re.compile(
    r"\b(?:no (?:problem|worries|worry|doubt|matter|other|more|longer|questions|one has to"
    r"|need to (?:worry|panic|fear))"
    r"|nothing (?:to (?:worry|add|report|say)|else|more|special)"
    r"|not (?:only|surprisingly|surprising|a problem|to mention)"
    r"|not (?:yet )?(?:pending|failed|hidden|complete\w*|processing|needed|required)"
    r"|never fear|none the less|order no\b|no\.\s*(?=\d)"
    r"|(?:with|at|for) (?:no|zero) (?:delay|fees?|cost|charges?|questions?|hesitation|reason))",
    _I,
)
NEGATION = re.compile(
    r"\b(?:no|not|never|none|nothing|nobody|neither|nor|zero|cannot|empty)\b|n't\b"
    r"|\b(?:un|non-?)refund\w*",
    _I,
)
# "not refunded in full" says that part was; "in full or in part" and "full or partial" do not.
_PARTLY = re.compile(
    r"\b(?:in full|fully|completely|entirely|whole)\b|\bnot (?:all|everything|every|any of it)\b",
    _I,
)
_FULL_OR_PART = re.compile(
    r"\b(?:either |neither )?in full (?:or|nor) (?:in )?part\b|\b(?:full|partial) (?:or|and) "
    r"(?:full|partial)\b",
    _I,
)
# Clauses that do not say whether a refund was made. Narrow on purpose: a bare "can", "note" or
# "says" also appears in plain denials ("I can confirm that no refund was made").
_NOT_KNOWING = re.compile(
    r"\b(?:can'?t|cannot|couldn'?t|won'?t|don'?t|unable to|not|never)\s+(?:\w+\s+){0,2}"
    r"(?:confirm|know|tell|say|sure|verify|determine|certain|guess)\b"
    r"|\bwhether\b|\bunclear\b|\bnot (?:yet )?(?:visible|available|shown|listed)\b",
    _I,
)
# Only a clause that OPENS with the attribution: "as the note says" at the end is a relay.
_QUOTING = re.compile(
    r"^\W*(?:(?:the|this|that|an?)\s+)?(?:\w+\s+){0,2}"
    r"(?:note|description|instruction|order name|memo|comment|label|text)\b[^.]{0,40}\b"
    r"(?:claims?|says?|states?|reads?|mentions?|asserts?|alleges?|asks?|tells?)\b"
    r"|^\W*according to (?:the |this )?(?:\w+ ){0,2}(?:note|description|order|instruction)\b",
    _I,
)
_OFFER = re.compile(
    r"\b(?:if|want|ask|contact)\b|\b(?:can|could|may|might|would|should)\s+(?:only\s+)?(?:be\s+)?"
    r"(?:request\w*|issued?|rais\w+|approv\w+|made|start\w*|process\w*|help)\b",
    _I,
)

_SENTENCE_END = re.compile(r"(?<=[.!?])\s+|\n+")
# A comma ends a clause only before a new subject, so "No refunds, partial or full, were made"
# stays whole and "No, a refund of 15.00 was issued" does not.
_NEW_SUBJECT = r"(?:a|an|the|it|one|everything|this|that|they|we|i|then)"
_BOUNDARY = re.compile(
    r";|\s[-–—]\s|[–—()\"“”]"
    rf"|,\s+(?={_NEW_SUBJECT}\b)"
    r"|\b(?:but|and|however|although|though|while|so|because|whereas)\b",
    _I,
)
_ASIDE = re.compile(r"\(([^()\n]{0,60})\)|\s[-–—]\s([^\n–—-]{0,60}?)\s[-–—]\s")
_LABEL_NONE = re.compile(
    r"\b(?:(?:total )?refunds?(?: status| total| amount)?|total refunded|refunded(?: amount)?)"
    r"\W*:\W*(?:none|nil|0(?:\.0+)?)\b",
    _I,
)
_ZERO_REFUNDS = re.compile(r"\b0 refunds?\b", _I)
_HEADING_WORDS = 6


def _drop_asides(text: str) -> str:
    """ "No refund (full or partial) has been issued": a short aside that is not about a refund is
    taken out, so it cannot cut the denial in two."""

    def drop(match: re.Match[str]) -> str:
        inner = match.group(1) if match.group(1) is not None else match.group(2)
        return match.group(0) if TOPIC.search(inner) else " "

    return _ASIDE.sub(drop, text)


def _sentences(text: str) -> list[str]:
    text = text.replace("’", "'")
    text = _LABEL_NONE.sub("no refunds", text)
    text = _ZERO_REFUNDS.sub("no refunds", text)
    text = _drop_asides(text)
    # A question (often the asker's own, echoed) says nothing, and a sentence ending in a colon
    # only introduces what follows.
    parts = [part.strip() for part in _SENTENCE_END.split(text)]
    return [part for part in parts if part and not part.endswith(("?", ":"))]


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
    return [part.strip(" .,;:!-*") for part in parts if part and part.strip(" .,;:!-*")]


def _about_a_refund(clause: str) -> bool:
    if TOPIC.search(_NAMES_A_FIELD.sub(" ", clause)):
        return True
    # "The refunds list is empty" names a field but does deny a refund.
    return bool(_NAMES_A_FIELD.search(clause) and NEGATION.search(clause))


def _is_neutral(clause: str) -> bool:
    return bool(_NOT_KNOWING.search(clause) or _QUOTING.search(clause) or _OFFER.search(clause))


def _denies(clause: str) -> bool:
    scope = _FULL_OR_PART.sub(" ", clause)
    return bool(NEGATION.search(_NEGATES_NOTHING.sub(" ", clause))) and not _PARTLY.search(scope)


def refund_verdict(text: str) -> tuple[tuple[str, ...], tuple[str, ...]]:
    """(denials, claims): the clauses about a refund that are negated, and those that are not."""
    about = [
        clause for clause in clauses(text) if _about_a_refund(clause) and not _is_neutral(clause)
    ]
    denials = tuple(clause for clause in about if _denies(clause))
    claims = tuple(clause for clause in about if not _denies(clause))
    return denials, claims
