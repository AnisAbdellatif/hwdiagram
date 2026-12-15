module inc8(input [7:0] a, output [7:0] y, output ready);
  assign y = a + 8'd1;
  assign ready = 1'b1;
endmodule

module hier(
  input clk,
  input rst_n,
  input en_n,
  input oe,
  input [7:0] d,
  inout [7:0] bus,
  output reg [7:0] q_rst,
  output reg [7:0] q_neg,
  output [7:0] y,
  output [7:0] bus_rd
);
  wire [7:0] sum = d + 8'd3;
  wire [7:0] inc_out;

  always @(posedge clk or negedge rst_n)
    if (!rst_n) q_rst <= 8'h5A;
    else if (!en_n) q_rst <= sum;

  always @(negedge clk)
    q_neg <= d;

  inc8 u_inc(.a(sum), .y(inc_out), .ready());
  assign y = inc_out;

  assign bus = oe ? d : 8'bz;
  assign bus_rd = bus;
endmodule
