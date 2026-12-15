module param_leaf #(parameter P = 0) (
  input A,
  output Y
);
  assign Y = P ? ~A : A;
endmodule

module param_top(
  input a,
  output y_inv,
  output y_pass
);
  param_leaf #(.P(1)) u_inv (.A(a), .Y(y_inv));
  param_leaf #(.P(0)) u_pass (.A(a), .Y(y_pass));
endmodule
