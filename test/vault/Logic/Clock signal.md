---
parent: "[[Digital design]]"
related:
  - "[[Sequential circuits]]"
summary: Periodic pulse that coordinates state updates
tags:
  - logic
  - timing
---
# Clock signal

A clock distributes a steady square wave across a synchronous circuit so every storage element updates at the same instant.

- Period $T$ and frequency $f = \frac{1}{T}$ set the time budget between stages.
- Rising-edge designs sample inputs on each $0 \to 1$ transition.
- Clock skew between registers narrows the window left for [[Setup time]].
