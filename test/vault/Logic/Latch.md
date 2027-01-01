---
parent: "[[Sequential circuits]]"
prerequisite:
  - "[[Combinational logic]]"
summary: Level-sensitive single-bit storage element
tags:
  - logic
  - exam
---
# Latch

A D latch is transparent while its enable input $E$ is high and freezes its stored bit as soon as $E$ falls low.

| $E$ | $D$ | $Q_{\text{next}}$ | Behaviour |
| --- | --- | --- | --- |
| 0 | $X$ | $Q$ | Hold previous bit |
| 1 | 0 | 0 | Follow input |
| 1 | 1 | 1 | Follow input |

Because changes pass straight through while enabled, placing two latches back to back with inverted enables creates an edge-triggered storage cell.
