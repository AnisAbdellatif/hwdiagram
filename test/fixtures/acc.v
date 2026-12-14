module acc(input clk, input en, input [7:0] x, output reg [7:0] q);
  always @(posedge clk) if (en) q <= q + x;
endmodule
