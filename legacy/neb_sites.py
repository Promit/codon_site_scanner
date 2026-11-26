"""
DEPRECATED PROTOTYPE — not maintained. Use web/scanner-core.js instead.

Part of the original PyQt app (see palindrome_scanner.py in this directory).
Kept for history;
no longer authoritative. See AGENTS.md.

NEB alphabetized recognition sites: load, normalize patterns, scan protein sequence.
Cleavage notations (/, parentheses) are stripped; IUPAC codes match DNA windows.
"""

from __future__ import annotations

import re
from itertools import product
from pathlib import Path

# Match concrete DNA to IUPAC pattern (NEB single-letter code).
_IUPAC_SETS: dict[str, frozenset[str]] = {
    "A": frozenset("A"),
    "C": frozenset("C"),
    "G": frozenset("G"),
    "T": frozenset("T"),
    "R": frozenset("AG"),
    "Y": frozenset("CT"),
    "W": frozenset("AT"),
    "S": frozenset("GC"),
    "M": frozenset("AC"),
    "K": frozenset("GT"),
    "B": frozenset("CGT"),
    "D": frozenset("AGT"),
    "H": frozenset("ACT"),
    "V": frozenset("ACG"),
    "N": frozenset("ACGT"),
}

# Skip very long sites (homing endonucleases etc.) to keep enumeration tractable.
MAX_PATTERN_LEN = 18


def _iupac_match(pattern: str, dna: str) -> bool:
    if len(pattern) != len(dna):
        return False
    for pc, dc in zip(pattern.upper(), dna.upper()):
        allowed = _IUPAC_SETS.get(pc, frozenset(pc))
        if dc not in allowed:
            return False
    return True


def clean_recognition(raw: str) -> str | None:
    """Remove cleavage / and (...) annotations; keep IUPAC DNA letters only."""
    s = raw.strip()
    while "(" in s:
        s = re.sub(r"\([^)]*\)", "", s)
    s = s.replace("/", "")
    s = s.replace("´", "").replace("'", "")
    s = "".join(s.split()).upper()
    allowed = set(_IUPAC_SETS.keys())
    if not s:
        return None
    for c in s:
        if c not in allowed:
            return None
    if len(s) > MAX_PATTERN_LEN:
        return None
    # NEB lists one 3 bp site (CCD); omit to avoid overwhelming matches.
    if len(s) < 4:
        return None
    return s


def parse_enzyme_names(cell: str) -> list[str]:
    """Extract display names from markdown [Name](url) links."""
    names = re.findall(r"\[([^\]]+)\]", cell)
    out: list[str] = []
    seen: set[str] = set()
    for n in names:
        n = n.strip()
        if n and n not in seen:
            seen.add(n)
            out.append(n)
    return out


def load_neb_table(path: Path | None = None) -> list[tuple[str, list[str]]]:
    """
    Returns list of (clean_pattern, enzyme_names) merged when patterns duplicate.
    """
    if path is None:
        path = Path(__file__).resolve().parent / "neb_sites_data.md"
    text = path.read_text(encoding="utf-8")
    merged: dict[str, list[str]] = {}
    for line in text.splitlines():
        line = line.strip()
        if not line.startswith("|"):
            continue
        parts = [p.strip() for p in line.split("|")]
        if len(parts) < 3:
            continue
        rec_cell = parts[1]
        enz_cell = parts[2]
        if rec_cell.lower() in ("recognition sequence", "---"):
            continue
        pat = clean_recognition(rec_cell)
        if not pat:
            continue
        enzymes = parse_enzyme_names(enz_cell)
        if not enzymes:
            enzymes = [enz_cell.strip() or "?"]
        if pat not in merged:
            merged[pat] = []
        for e in enzymes:
            if e not in merged[pat]:
                merged[pat].append(e)
    # Shorter patterns first (fewer codons to enumerate per window).
    return [(p, merged[p]) for p in sorted(merged.keys(), key=len)]


_NEB_ENTRIES: list[tuple[str, list[str]]] | None = None


def neb_entries() -> list[tuple[str, list[str]]]:
    global _NEB_ENTRIES
    if _NEB_ENTRIES is None:
        _NEB_ENTRIES = load_neb_table()
    return _NEB_ENTRIES


def codon_window_size(pattern_len: int) -> int:
    """Consecutive amino acids needed so 3W nt spans every frame for length-L window."""
    return max(1, (pattern_len + 4) // 3)


def scan_recognition_sites(
    seq: str,
) -> list[tuple[int, int, str, str, str, str]]:
    """
    Returns rows:
    (aa_start_index, frame_offset, matched_bases, pattern, enzyme_names, aa_context)
    """
    from palindrome_scanner import AA_TO_CODONS

    def six_aa_ctx(triplet_start: int) -> str:
        lo = max(0, triplet_start - 2)
        return seq[lo : lo + 6]

    results: list[tuple[int, int, str, str, str, str]] = []
    n = len(seq)
    if n < 2:
        return results

    by_len: dict[int, list[tuple[str, str]]] = {}
    for pattern, enzymes in neb_entries():
        L = len(pattern)
        enz_label = ", ".join(enzymes)
        by_len.setdefault(L, []).append((pattern, enz_label))

    seen: set[tuple[int, int, str, str]] = set()
    for L in sorted(by_len.keys()):
        patterns = by_len[L]
        W = codon_window_size(L)
        if W > n:
            continue
        for i in range(n - W + 1):
            chunk = seq[i : i + W]
            if any(aa not in AA_TO_CODONS for aa in chunk):
                continue
            codon_lists = [AA_TO_CODONS[aa] for aa in chunk]
            for codon_choice in product(*codon_lists):
                dna = "".join(codon_choice)
                max_f = len(dna) - L
                if max_f < 0:
                    continue
                for f in range(max_f + 1):
                    sub = dna[f : f + L]
                    for pattern, enz_label in patterns:
                        if not _iupac_match(pattern, sub):
                            continue
                        key = (i, f, sub, pattern)
                        if key in seen:
                            continue
                        seen.add(key)
                        ctx = six_aa_ctx(i)
                        results.append((i, f, sub, pattern, enz_label, ctx))
    return sorted(results, key=lambda r: (r[0], r[1], r[3], r[4]))
