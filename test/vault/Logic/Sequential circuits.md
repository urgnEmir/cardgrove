---
parent: "[[Digital design]]"
prerequisite:
  - "[[Combinational logic]]"
  - "[[Clock signal]]"
summary: Circuits whose output depends on past state
tags:
  - logic
---
# Sequential circuits

Sequential circuits pair combinational gates with feedback loops that remember previous values. In synchronous designs, state changes only at active clock edges, preventing glitches from rippling across stages.

Core building blocks move upward from a single [[Latch]] or [[Flip-flop]] to multi-bit banks and a complete [[Finite state machine]].
