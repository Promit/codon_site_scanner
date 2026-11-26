#!/usr/bin/env python3
"""
DEPRECATED PROTOTYPE — not maintained. Use the web app in web/ instead.

This PyQt desktop app was the original implementation and served as the
semantic reference while web/scanner-core.js was written. It still runs, and is
kept for history, but it is no longer authoritative: the frozen contract for
scan behaviour is GOLDEN_CASES in web/selftest.js. Do not add features here, do
not port web changes back, and do not treat a disagreement with the web app as
a web bug. See AGENTS.md.

Its scan also uses the original brute-force algorithm, roughly 60x slower than
the web core on a typical protein.

Scan amino acid sequences for potential 6-bp DNA palindromes: for each run of
three consecutive residues, enumerate codon triples and test every 6-nt window
that fits inside the 9 nt (offsets 0–2), so palindromes that straddle codon
boundaries are included.
"""

from __future__ import annotations

import html
import sys
from itertools import product
from pathlib import Path
from typing import Iterable

from PyQt6.QtGui import QColor, QTextCharFormat

from neb_sites import codon_window_size, scan_recognition_sites
from PyQt6.QtWidgets import (
    QApplication,
    QCheckBox,
    QFileDialog,
    QHBoxLayout,
    QLabel,
    QMainWindow,
    QMessageBox,
    QPushButton,
    QTableWidget,
    QTableWidgetItem,
    QTextEdit,
    QVBoxLayout,
    QWidget,
)

# Standard genetic code: DNA codons -> one-letter amino acid
_GENETIC_CODE: dict[str, str] = {
    "TTT": "F",
    "TTC": "F",
    "TTA": "L",
    "TTG": "L",
    "TCT": "S",
    "TCC": "S",
    "TCA": "S",
    "TCG": "S",
    "TAT": "Y",
    "TAC": "Y",
    "TAA": "*",
    "TAG": "*",
    "TGT": "C",
    "TGC": "C",
    "TGA": "*",
    "TGG": "W",
    "CTT": "L",
    "CTC": "L",
    "CTA": "L",
    "CTG": "L",
    "CCT": "P",
    "CCC": "P",
    "CCA": "P",
    "CCG": "P",
    "CAT": "H",
    "CAC": "H",
    "CAA": "Q",
    "CAG": "Q",
    "CGT": "R",
    "CGC": "R",
    "CGA": "R",
    "CGG": "R",
    "ATT": "I",
    "ATC": "I",
    "ATA": "I",
    "ATG": "M",
    "ACT": "T",
    "ACC": "T",
    "ACA": "T",
    "ACG": "T",
    "AAT": "N",
    "AAC": "N",
    "AAA": "K",
    "AAG": "K",
    "AGT": "S",
    "AGC": "S",
    "AGA": "R",
    "AGG": "R",
    "GTT": "V",
    "GTC": "V",
    "GTA": "V",
    "GTG": "V",
    "GCT": "A",
    "GCC": "A",
    "GCA": "A",
    "GCG": "A",
    "GAT": "D",
    "GAC": "D",
    "GAA": "E",
    "GAG": "E",
    "GGT": "G",
    "GGC": "G",
    "GGA": "G",
    "GGG": "G",
}

_COMPLEMENT = str.maketrans("ACGTacgt", "TGCAtgca")


def reverse_complement(seq: str) -> str:
    return seq.translate(_COMPLEMENT)[::-1]


def is_six_base_palindrome(bases: str) -> bool:
    if len(bases) != 6:
        return False
    return bases.upper() == reverse_complement(bases.upper())


def build_aa_to_codons() -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for codon, aa in _GENETIC_CODE.items():
        if aa == "*":
            continue
        out.setdefault(aa, []).append(codon)
    return out


AA_TO_CODONS = build_aa_to_codons()
VALID_AA = frozenset(AA_TO_CODONS.keys())


def normalize_sequence(raw: str) -> str:
    s = "".join(c for c in raw.upper() if not c.isspace())
    return s


def six_aa_context(seq: str, triplet_start: int) -> str:
    """Up to six residues starting two positions before the triplet window."""
    lo = max(0, triplet_start - 2)
    return seq[lo : lo + 6]


def scan_palindromes(seq: str) -> list[tuple[int, int, str, str]]:
    """
    Find 6-bp reverse-complement palindromes that can appear within three
    consecutive codons (9 nt): for each triplet of amino acids, enumerate all
    codon triples and test 6-mer windows at nucleotide offsets 0, 1, and 2.

    Returns rows of (triplet_start_index, frame_offset, six_bases, six_aa_context).
    frame_offset is 0, 1, or 2 (which 6-bp window inside the 9-bp stretch).
    """
    results: list[tuple[int, int, str, str]] = []
    n = len(seq)
    if n < 3:
        return results

    seen: set[tuple[int, int, str]] = set()
    for i in range(n - 2):
        a, b, c = seq[i], seq[i + 1], seq[i + 2]
        if (
            a not in AA_TO_CODONS
            or b not in AA_TO_CODONS
            or c not in AA_TO_CODONS
        ):
            continue
        for c1, c2, c3 in product(
            AA_TO_CODONS[a], AA_TO_CODONS[b], AA_TO_CODONS[c]
        ):
            nine = c1 + c2 + c3
            for frame in range(3):
                six = nine[frame : frame + 6]
                if len(six) != 6:
                    continue
                if not is_six_base_palindrome(six):
                    continue
                key = (i, frame, six)
                if key in seen:
                    continue
                seen.add(key)
                ctx = six_aa_context(seq, i)
                results.append((i, frame, six, ctx))
    return results


def find_one_codon_triple(
    seq: str, triplet_start: int, frame: int, six: str
) -> tuple[str, str, str] | None:
    """Return one (c1,c2,c3) that yields `six` at `frame` for residues at triplet_start..+2."""
    a, b, c = (
        seq[triplet_start],
        seq[triplet_start + 1],
        seq[triplet_start + 2],
    )
    for c1, c2, c3 in product(AA_TO_CODONS[a], AA_TO_CODONS[b], AA_TO_CODONS[c]):
        nine = c1 + c2 + c3
        if nine[frame : frame + 6] == six:
            return (c1, c2, c3)
    return None


def split_six_by_codons(c1: str, c2: str, c3: str, frame: int) -> tuple[str, str, str]:
    """Split the 6-mer into the three codon columns (residues i,i+1,i+2)."""
    nine = c1 + c2 + c3
    parts = ["", "", ""]
    for k in range(6):
        pos = frame + k
        parts[pos // 3] += nine[pos]
    return (parts[0], parts[1], parts[2])


def build_results_html(
    seq: str, hits: list[tuple[int, int, str, str]]
) -> str:
    """HTML matching the layout of Output.html (grid + split bases)."""
    n = len(seq)
    esc_seq = html.escape(seq)

    header_cells = ['<td align="center"><span class="AminoAcid">----</span></td>']
    for ch in seq:
        header_cells.append(
            f'<td align="center"><span class="AminoAcid">{html.escape(ch)}</span></td>'
        )
    header_cells.append('<td align="center"><span class="AminoAcid">-</span></td>')

    body_rows: list[str] = []
    for row_idx, (triplet_start, frame, six, _ctx) in enumerate(hits):
        triple = find_one_codon_triple(seq, triplet_start, frame, six)
        if triple is None:
            continue
        c1, c2, c3 = triple
        p0, p1, p2 = split_six_by_codons(c1, c2, c3, frame)
        cells: list[str] = [
            f'<td align="center"><span class="Count">{row_idx}</span></td>'
        ]
        # Columns 1..n map to seq[0]..seq[n-1]; column n+1 is trailing dash.
        for col in range(n):
            if col == triplet_start:
                seg, align = p0, "right"
            elif col == triplet_start + 1:
                seg, align = p1, "center"
            elif col == triplet_start + 2:
                seg, align = p2, "left"
            else:
                seg, align = "", ""

            if not seg:
                cells.append('<td align="center">-</td>')
            else:
                cells.append(
                    f'<td align="{align}"><span class="Bases">'
                    f"{html.escape(seg)}</span></td>"
                )
        cells.append('<td align="center">-</td>')
        body_rows.append("\t\t\t<tr>\n\t\t\t\t" + "\n\t\t\t\t".join(cells) + "\n\t\t\t</tr>")

    count = len(body_rows)
    header_line = "\n\t\t\t\t".join(header_cells)

    return f"""<html>
\t<head>
\t\t<title>Palindromes Found</title>
\t\t<style>
\t\t\ttd {{ width: 2em; }}
\t\t\tdiv.Info {{ font-size: 22px; font-weight: normal; }}
\t\t\tspan.AminoAcid {{ font-size: 20px; font-weight: bold; }}
\t\t\tspan.Count {{ font-size: 20px; font-weight: bold; }}
\t\t\tspan.Bases {{ font-family: Courier New; font-size: 20px; }}
\t\t</style>
\t</head>
\t<body>
\t\t<h1>Palindrome Search Results</h1>
\t\t<div class="Info">
<b>Original Sequence:</b> {esc_seq} <br />
<b>Palindromes Found:</b> {count} <br />
</div>
\t\t<table border="1" cellpadding="0" cellspacing="0" bordercolorlight="#666666" bordercolordark="#666666">
\t\t\t<tr>
\t\t\t\t{header_line}
\t\t\t</tr>
{chr(10).join(body_rows)}
\t\t</table>
\t</body>
</html>
"""


def find_codon_w_tuple(
    seq: str, aa_start: int, W: int, frame: int, substr: str
) -> tuple[str, ...] | None:
    """One codon assignment for W consecutive residues whose DNA contains substr at frame."""
    chunk = seq[aa_start : aa_start + W]
    if len(chunk) != W:
        return None
    L = len(substr)
    for choice in product(*[AA_TO_CODONS[aa] for aa in chunk]):
        dna = "".join(choice)
        if frame + L > len(dna):
            continue
        if dna[frame : frame + L] == substr:
            return choice
    return None


def split_substr_across_w_codons(
    dna: str, frame: int, L: int, W: int
) -> list[str]:
    """Split L-mer dna[frame:frame+L] into W codon-sized segment strings."""
    parts: list[str] = [""] * W
    for k in range(L):
        pos = frame + k
        parts[pos // 3] += dna[pos]
    return parts


def _segment_alignment(j: int, left_j: int, right_j: int) -> str:
    if left_j == right_j:
        return "center"
    if j == left_j:
        return "right"
    if j == right_j:
        return "left"
    return "center"


_RECOGNITION_HEADER_REPEAT_EVERY = 20


def build_recognition_results_html(
    seq: str, hits: list[tuple[int, int, str, str, str, str]]
) -> str:
    """Same grid style as palindrome export, plus a rightmost column for enzyme names."""
    n = len(seq)
    esc_seq = html.escape(seq)

    header_cells = ['<td align="center"><span class="AminoAcid">----</span></td>']
    for ch in seq:
        header_cells.append(
            f'<td align="center"><span class="AminoAcid">{html.escape(ch)}</span></td>'
        )
    header_cells.append('<td align="center"><span class="AminoAcid">-</span></td>')
    header_cells.append(
        '<td class="enzyme-col" align="center"><span class="EnzymeHeader">Enzyme</span></td>'
    )

    body_rows: list[str] = []
    for row_idx, (aa_start, frame, bases, pattern, enzyme, _ctx) in enumerate(hits):
        L = len(bases)
        W = codon_window_size(len(pattern))
        triple = find_codon_w_tuple(seq, aa_start, W, frame, bases)
        if triple is None:
            continue
        dna = "".join(triple)
        parts = split_substr_across_w_codons(dna, frame, L, W)
        nonempty = [j for j in range(W) if parts[j]]
        if not nonempty:
            continue
        left_j, right_j = min(nonempty), max(nonempty)

        cells: list[str] = [
            f'<td align="center"><span class="Count">{row_idx}</span></td>'
        ]
        for col in range(n):
            if col < aa_start or col > aa_start + W - 1:
                cells.append('<td align="center">-</td>')
                continue
            j = col - aa_start
            seg = parts[j]
            if not seg:
                cells.append('<td align="center">-</td>')
            else:
                align = _segment_alignment(j, left_j, right_j)
                cells.append(
                    f'<td align="{align}"><span class="Bases">'
                    f"{html.escape(seg)}</span></td>"
                )
        cells.append('<td align="center">-</td>')
        cells.append(
            f'<td class="enzyme-col" align="left"><span class="Enzyme">'
            f"{html.escape(enzyme)}</span></td>"
        )
        body_rows.append("\t\t\t<tr>\n\t\t\t\t" + "\n\t\t\t\t".join(cells) + "\n\t\t\t</tr>")

    count = len(body_rows)
    header_line = "\n\t\t\t\t".join(header_cells)
    header_row = f"\t\t\t<tr>\n\t\t\t\t{header_line}\n\t\t\t</tr>"
    table_rows: list[str] = [header_row]
    for i, row in enumerate(body_rows):
        if i > 0 and i % _RECOGNITION_HEADER_REPEAT_EVERY == 0:
            table_rows.append(header_row)
        table_rows.append(row)

    return f"""<html>
\t<head>
\t\t<title>Recognition Sites Found</title>
\t\t<style>
\t\t\ttd {{ width: 2em; }}
\t\t\ttd.enzyme-col {{ width: auto; min-width: max-content; max-width: none; white-space: normal; vertical-align: top; }}
\t\t\tdiv.Info {{ font-size: 22px; font-weight: normal; }}
\t\t\tspan.AminoAcid {{ font-size: 20px; font-weight: bold; }}
\t\t\tspan.Count {{ font-size: 20px; font-weight: bold; }}
\t\t\tspan.Bases {{ font-family: Courier New; font-size: 20px; }}
\t\t\tspan.EnzymeHeader {{ font-size: 18px; font-weight: bold; }}
\t\t\tspan.Enzyme {{ font-size: 16px; font-family: sans-serif; }}
\t\t</style>
\t</head>
\t<body>
\t\t<h1>Recognition Site Search Results</h1>
\t\t<div class="Info">
<b>Original Sequence:</b> {esc_seq} <br />
<b>Sites Found:</b> {count} <br />
</div>
\t\t<table border="1" cellpadding="0" cellspacing="0" bordercolorlight="#666666" bordercolordark="#666666">
{chr(10).join(table_rows)}
\t\t</table>
\t</body>
</html>
"""


class MainWindow(QMainWindow):
    def __init__(self) -> None:
        super().__init__()
        self.setWindowTitle("Amino acid → DNA site scanner")
        self._highlight_format = QTextCharFormat()
        self._highlight_format.setBackground(QColor(255, 235, 150))
        self._highlight_format.setForeground(QColor(80, 40, 0))
        self._last_seq: str = ""
        self._last_hits: list[tuple[int, int, str, str]] = []
        self._last_scan_mode: str = "palindrome"
        self._last_recognition_hits_raw: list[
            tuple[int, int, str, str, str, str]
        ] | None = None

        central = QWidget()
        self.setCentralWidget(central)
        root = QVBoxLayout(central)

        row = QHBoxLayout()
        left_col = QVBoxLayout()
        left_col.addWidget(QLabel("Amino acid sequence (one letter per residue)"))
        self.sequence_edit = QTextEdit()
        self.sequence_edit.setPlaceholderText(
            "Paste or type a sequence, e.g. MKFLVLLFNILCLFPVLAADNH…"
        )
        self.sequence_edit.setMinimumWidth(320)
        left_col.addWidget(self.sequence_edit)

        right_col = QVBoxLayout()
        self.results_caption = QLabel(
            "Results (run Palindrome scan or Recognition site scan)"
        )
        right_col.addWidget(self.results_caption)
        self.table = QTableWidget(0, 5)
        self.table.setHorizontalHeaderLabels(
            [
                "AA start",
                "Frame",
                "Bases",
                "AA context (≤6)",
                "Enzyme",
            ]
        )
        self.table.horizontalHeader().setStretchLastSection(True)
        self.table.setSelectionBehavior(QTableWidget.SelectionBehavior.SelectRows)
        self.table.setEditTriggers(QTableWidget.EditTrigger.NoEditTriggers)
        right_col.addWidget(self.table)

        row.addLayout(left_col, 1)
        row.addLayout(right_col, 1)
        root.addLayout(row)

        btn_row = QHBoxLayout()
        self.palindrome_scan_btn = QPushButton("Palindrome scan")
        self.recognition_scan_btn = QPushButton("Recognition site scan")
        self.clear_btn = QPushButton("Clear")
        self.save_btn = QPushButton("Save HTML…")
        btn_row.addWidget(self.palindrome_scan_btn)
        btn_row.addWidget(self.recognition_scan_btn)
        self.dedupe_recognition_cb = QCheckBox(
            "Combine identical recognition sites"
        )
        self.dedupe_recognition_cb.setToolTip(
            "Keep one row per amino-acid start index and enzyme; merge duplicate matches."
        )
        self.dedupe_recognition_cb.setChecked(True)
        btn_row.addWidget(self.dedupe_recognition_cb)
        btn_row.addWidget(self.clear_btn)
        btn_row.addWidget(self.save_btn)
        btn_row.addStretch()
        root.addLayout(btn_row)

        self.palindrome_scan_btn.clicked.connect(self._on_palindrome_scan)
        self.recognition_scan_btn.clicked.connect(self._on_recognition_scan)
        self.dedupe_recognition_cb.stateChanged.connect(
            self._on_dedupe_recognition_changed
        )
        self.clear_btn.clicked.connect(self._on_clear)
        self.save_btn.clicked.connect(self._on_save)

    def _apply_highlights(
        self, seq: str, spans: Iterable[tuple[int, int]]
    ) -> None:
        """Highlight [start, start+length) for each span."""
        self.sequence_edit.blockSignals(True)
        self.sequence_edit.clear()
        self.sequence_edit.setPlainText(seq)
        cursor = self.sequence_edit.textCursor()
        for start, length in sorted(set(spans)):
            if start < 0 or length < 1 or start + length > len(seq):
                continue
            cursor.setPosition(start)
            cursor.movePosition(
                cursor.MoveOperation.Right, cursor.MoveMode.KeepAnchor, length
            )
            cursor.mergeCharFormat(self._highlight_format)
            cursor.clearSelection()
        self.sequence_edit.blockSignals(False)

    @staticmethod
    def _dedupe_recognition_hits(
        hits: list[tuple[int, int, str, str, str, str]],
    ) -> list[tuple[int, int, str, str, str, str]]:
        seen: set[tuple[int, str]] = set()
        out: list[tuple[int, int, str, str, str, str]] = []
        for row in hits:
            aa_idx, frame, bases, pattern, enzyme, ctx = row
            key = (aa_idx, enzyme)
            if key in seen:
                continue
            seen.add(key)
            out.append(row)
        return out

    def _populate_recognition_table(
        self,
        seq: str,
        hits: list[tuple[int, int, str, str, str, str]],
    ) -> None:
        self.table.setRowCount(0)
        spans: list[tuple[int, int]] = []
        for row_idx, (aa_idx, frame, bases, pattern, enzyme, ctx) in enumerate(hits):
            self.table.insertRow(row_idx)
            self.table.setItem(row_idx, 0, QTableWidgetItem(str(aa_idx)))
            self.table.setItem(row_idx, 1, QTableWidgetItem(str(frame)))
            self.table.setItem(row_idx, 2, QTableWidgetItem(bases))
            self.table.setItem(row_idx, 3, QTableWidgetItem(ctx))
            self.table.setItem(row_idx, 4, QTableWidgetItem(enzyme))
            w = codon_window_size(len(pattern))
            spans.append((aa_idx, w))
        self._apply_highlights(seq, spans)
        self.table.resizeColumnsToContents()

    def _on_dedupe_recognition_changed(self) -> None:
        if self._last_scan_mode != "recognition":
            return
        if self._last_recognition_hits_raw is None:
            return
        hits = (
            self._dedupe_recognition_hits(self._last_recognition_hits_raw)
            if self.dedupe_recognition_cb.isChecked()
            else list(self._last_recognition_hits_raw)
        )
        self._populate_recognition_table(self._last_seq, hits)

    def _on_palindrome_scan(self) -> None:
        raw = self.sequence_edit.toPlainText()
        seq = normalize_sequence(raw)
        if not seq:
            QMessageBox.information(self, "Scan", "Enter an amino acid sequence first.")
            return

        bad = sorted({c for c in seq if c not in VALID_AA})
        if bad:
            QMessageBox.warning(
                self,
                "Invalid residues",
                "Unknown or unsupported letters: " + ", ".join(bad),
            )
            return

        hits = scan_palindromes(seq)
        self._last_seq = seq
        self._last_hits = hits
        self._last_recognition_hits_raw = None
        self._last_scan_mode = "palindrome"
        self.results_caption.setText(
            "Palindrome scan: 6-bp RC palindromes (3 codons; frame = nt offset in 9 bp)"
        )
        self.table.setRowCount(0)
        spans: list[tuple[int, int]] = []
        for row_idx, (aa_idx, frame, bases, ctx) in enumerate(hits):
            self.table.insertRow(row_idx)
            self.table.setItem(row_idx, 0, QTableWidgetItem(str(aa_idx)))
            self.table.setItem(row_idx, 1, QTableWidgetItem(str(frame)))
            self.table.setItem(row_idx, 2, QTableWidgetItem(bases))
            self.table.setItem(row_idx, 3, QTableWidgetItem(ctx))
            self.table.setItem(row_idx, 4, QTableWidgetItem(""))
            spans.append((aa_idx, 3))

        self._apply_highlights(seq, spans)
        self.table.resizeColumnsToContents()

    def _on_recognition_scan(self) -> None:
        raw = self.sequence_edit.toPlainText()
        seq = normalize_sequence(raw)
        if not seq:
            QMessageBox.information(
                self, "Recognition site scan", "Enter an amino acid sequence first."
            )
            return

        bad = sorted({c for c in seq if c not in VALID_AA})
        if bad:
            QMessageBox.warning(
                self,
                "Invalid residues",
                "Unknown or unsupported letters: " + ", ".join(bad),
            )
            return

        raw = scan_recognition_sites(seq)
        self._last_seq = seq
        self._last_hits = []
        self._last_scan_mode = "recognition"
        self._last_recognition_hits_raw = raw
        self.results_caption.setText(
            "Recognition site scan: NEB alphabetized sites (cleavage / and (n/m) omitted)"
        )
        hits = (
            self._dedupe_recognition_hits(raw)
            if self.dedupe_recognition_cb.isChecked()
            else raw
        )
        self._populate_recognition_table(seq, hits)

    def _on_clear(self) -> None:
        self.sequence_edit.clear()
        self.table.setRowCount(0)
        self._last_seq = ""
        self._last_hits = []
        self._last_recognition_hits_raw = None
        self._last_scan_mode = "palindrome"

    def _on_save(self) -> None:
        if self._last_scan_mode == "palindrome":
            if not self._last_hits:
                QMessageBox.information(
                    self,
                    "Save HTML",
                    "Run Palindrome scan first so there are results to save.",
                )
                return
            default_name = "palindrome_results.html"
            html_body = build_results_html(self._last_seq, self._last_hits)
        elif self._last_scan_mode == "recognition":
            if self._last_recognition_hits_raw is None:
                QMessageBox.information(
                    self,
                    "Save HTML",
                    "Run Recognition site scan first so there are results to save.",
                )
                return
            hits = (
                self._dedupe_recognition_hits(self._last_recognition_hits_raw)
                if self.dedupe_recognition_cb.isChecked()
                else list(self._last_recognition_hits_raw)
            )
            if not hits:
                QMessageBox.information(
                    self,
                    "Save HTML",
                    "No recognition hits to export.",
                )
                return
            default_name = "recognition_results.html"
            html_body = build_recognition_results_html(self._last_seq, hits)
        else:
            return

        path, _ = QFileDialog.getSaveFileName(
            self,
            "Save results as HTML",
            str(Path.home() / default_name),
            "HTML files (*.html);;All files (*)",
        )
        if not path:
            return
        p = Path(path)
        if p.suffix.lower() != ".html":
            p = p.with_suffix(".html")
        try:
            p.write_text(html_body, encoding="utf-8")
        except OSError as e:
            QMessageBox.warning(self, "Save HTML", str(e))
            return
        QMessageBox.information(self, "Save HTML", f"Saved:\n{p}")


def main() -> None:
    app = QApplication(sys.argv)
    w = MainWindow()
    w.resize(1100, 480)
    w.show()
    sys.exit(app.exec())


if __name__ == "__main__":
    main()
