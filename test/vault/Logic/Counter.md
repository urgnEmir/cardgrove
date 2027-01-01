---
parent: "[[Sequential circuits]]"
prerequisite:
  - "[[Flip-flop]]"
summary: Advances through a fixed state sequence each cycle
tags:
  - logic
  - exam
---
# Counter

A synchronous binary counter feeds combinational increment logic back into a small bank of flip-flops so the stored value steps by one on every clock edge.

| Cycle | $Q_1$ | $Q_0$ | Next |
| --- | --- | --- | --- |
| 0 | 0 | 0 | 01 |
| 1 | 0 | 1 | 10 |
| 2 | 1 | 0 | 11 |
| 3 | 1 | 1 | 00 |

```verilog
always_ff @(posedge clk or posedge rst) begin
  count <= rst ? 4'd0 : count + 4'd1;
end
```
