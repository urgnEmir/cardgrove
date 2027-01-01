---
parent: "[[Sequential circuits]]"
prerequisite:
  - "[[Register]]"
related:
  - "[[Counter]]"
summary: Moves bits one stage forward on every clock tick
tags:
  - logic
---
# Shift register

A shift register chains flip-flops in series so each stage hands its bit to the next on every active edge.

Common uses include converting serial streams into parallel words, building delay lines, and feeding a bit back to form a ring counter.
