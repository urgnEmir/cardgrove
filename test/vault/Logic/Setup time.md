# Setup time

Setup time $t_{\text{su}}$ is the minimum interval before an active clock edge during which the data input must remain stable so the flip-flop samples it reliably.

$$T_{\text{clk}} \ge t_{\text{cq}} + t_{\text{comb}} + t_{\text{su}}$$

Violating this window can push the storage node into a metastable state that takes longer than expected to resolve.
