module slice(input [7:0] a, input [7:0] b, output [7:0] y);
  assign y = {a[3:0], b[7:4]};
endmodule
