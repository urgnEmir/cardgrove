---
parent: "[[Sequential circuits]]"
prerequisite:
  - "[[Flip-flop]]"
related:
  - "[[Shift register]]"
summary: Parallel bank of flip-flops sharing a clock
tags:
  - logic
---
# Register

An $n$-bit register groups $n$ flip-flops under one clock and an optional write-enable line so an entire word is captured together.

Every bit in the bank faces the same [[Setup time]] deadline before the rising edge.
