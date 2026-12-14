module muxcmp(input [3:0] a, input [3:0] b, output [3:0] y, output gt);
  assign gt = a > b;
  assign y = gt ? a : 4'b0010;
endmodule
