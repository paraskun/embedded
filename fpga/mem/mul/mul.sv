`timescale 1ns / 1ps

module mul(
  input  [3:0] a,
  input  [3:0] b,
  output [7:0] r
  );
  
  logic [7:0] rom [0:255];

  initial begin
    $readmemh("mul.mem", rom);
  end

  assign r = rom[{a, b}];

endmodule
