module mem_mixed(
  input clk0,
  input clk1,
  input we0,
  input we1,
  input [1:0] wa0,
  input [1:0] wa1,
  input [1:0] ra,
  input [7:0] wd0,
  input [7:0] wd1,
  output [7:0] rd
);
  reg [7:0] mem [0:3];
  always @(posedge clk0) if (we0) mem[wa0] <= wd0;
  always @(negedge clk1) if (we1) mem[wa1] <= wd1;
  assign rd = mem[ra];
endmodule
