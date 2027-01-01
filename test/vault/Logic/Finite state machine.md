---
parent: "[[Sequential circuits]]"
prerequisite:
  - "[[Register]]"
  - "[[Combinational logic]]"
summary: State register paired with next-state logic
tags:
  - logic
  - exam
---
# Finite state machine

A finite state machine holds its current state in a register and computes the next state from the present state and external inputs.

| Style | Output depends on | Reaction speed |
| --- | --- | --- |
| Moore | Current state only | Next clock edge |
| Mealy | Current state and inputs | Same cycle |
