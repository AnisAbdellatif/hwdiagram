module main(
  input d,
  inout [1:0] pad,
  output sense
);
  assign pad[0] = ~d;
  assign sense = pad[1];
endmodule
