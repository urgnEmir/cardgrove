---
summary: From logic gates to clocked state machines
tags:
  - logic
  - overview
---
# Digital design

Digital circuits represent information as discrete high and low voltage levels. Systems split cleanly into two families depending on whether past inputs matter.

| Family | Depends on | Building block |
| --- | --- | --- |
| Combinational | Current inputs only | Logic gates, muxes |
| Sequential | Current inputs and state | Latches, flip-flops |

Every clocked chip combines fast combinational blocks with storage elements held in step by a shared [[Clock signal]].
