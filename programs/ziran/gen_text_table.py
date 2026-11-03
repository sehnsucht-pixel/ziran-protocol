#!/usr/bin/env python3
"""Writes programs/ziran/src/text_table.rs from data/chapters.json (80D).

Run from the repo root:  python3 programs/ziran/gen_text_table.py
The text never changes; this exists so the table can be checked, not hand-edited.
"""
import hashlib, json

d = json.load(open("data/chapters.json", encoding="utf-8"))
text = d["full_text"]
lengths = d["chapter_lengths"]
assert len(text) == 5288 and sum(lengths) == 5288 and len(lengths) == 81
assert all(len(c.encode("utf-8")) == 3 for c in text), "every character must be 3 bytes in UTF-8"
digest = hashlib.sha256(text.encode("utf-8")).digest()

out = []
out.append("//! Generated from data/chapters.json by programs/ziran/gen_text_table.py - DO NOT hand-edit.")
out.append("//! The Tao Te Ching, Wang Bi edition: 81 chapters, 5,288 characters (80D, 81D).")
out.append("")
out.append("/// The whole text in UTF-8. Every character is exactly 3 bytes, so character `i` is")
out.append("/// bytes `3*i .. 3*i + 3` (checked by a unit test against data/chapters.json).")
lines = [text[i:i + 40] for i in range(0, len(text), 40)]
out.append("pub const TEXT: &str = concat!(")
for l in lines:
    out.append(f'    "{l}",')
out.append(");")
out.append("")
out.append("/// Characters in each chapter, chapter 1 first.")
out.append("pub const CHAPTER_LENGTHS: [u16; 81] = [")
for i in range(0, 81, 20):
    out.append("    " + ", ".join(str(x) for x in lengths[i:i + 20]) + ",")
out.append("];")
out.append("")
out.append("/// SHA-256 of `TEXT` - the fingerprint the genesis record carries (81E).")
out.append("pub const TEXT_SHA256: [u8; 32] = [")
for i in range(0, 32, 16):
    out.append("    " + ", ".join(f"0x{b:02x}" for b in digest[i:i + 16]) + ",")
out.append("];")
open("programs/ziran/src/text_table.rs", "w", encoding="utf-8").write("\n".join(out) + "\n")
print("wrote programs/ziran/src/text_table.rs")
