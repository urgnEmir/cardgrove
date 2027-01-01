---
parent: "[[Digital design]]"
related:
  - "[[Sequential circuits]]"
summary: Outputs depend only on current inputs
tags:
  - logic
---
# Combinational logic

A combinational network has no internal memory: after propagation delay settles, its output is a pure Boolean function of the present inputs.

For a 2-to-1 multiplexer with select line $S$:

$$Y = \bar{S} \cdot A + S \cdot B$$

| $S$ | $Y$ |
| --- | --- |
| 0 | $A$ |
| 1 | $B$ |
