---
parent: "[[Sequential circuits]]"
prerequisite:
  - "[[Latch]]"
related:
  - "[[Counter]]"
summary: Edge-triggered single-bit memory cell
tags:
  - logic
  - exam
---
# Flip-flop

A D flip-flop captures its data input $D$ only on the rising edge of the clock and holds $Q$ steady for the rest of the cycle:

$$Q(t + 1) = D(t)$$

```verilog
always_ff @(posedge clk) begin
  q <= d;
end
```

Unlike a [[Latch]], changes on $D$ away from the clock edge are ignored, provided the signal meets the required [[Setup time]].
