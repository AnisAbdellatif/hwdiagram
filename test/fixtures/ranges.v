module ranges(
  input clk,
  input [7:4] x,
  input [1:4] u,
  input [7:0] a,
  input [7:0] b,
  output [1:0] hi_out,
  output bit5,
  output [1:0] u_out,
  output [3:0] sum_mid,
  output [3:0] reg_mid
);
  assign hi_out = x[7:6];
  assign bit5 = x[5];
  assign u_out = u[1:2];

  wire [7:0] s = a + b;
  assign sum_mid = s[6:3];

  reg [7:0] r;
  always @(posedge clk)
    r <= {a[3:0], b[3:0]};
  assign reg_mid = r[6:3];
endmodule
