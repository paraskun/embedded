`timescale 1ns / 1ps

module tb_mul();

  logic [3:0] a;
  logic [3:0] b;
  logic [7:0] r;
  logic [7:0] expected;

  mul DUT(.a(a), .b(b), .r(r));

  initial begin
    $dumpfile("sim.vcd");
    $dumpvars(0, tb_mul);

    for (int i = 0; i < 16; i++) begin
      for (int j = 0; j < 16; j++) begin
        a = i[3:0];
        b = j[3:0];

        expected = i * j; #1;

        if (r !== expected) begin
          $fatal(1, "%0d * %0d: expected 0x%02h, got 0x%02h", a, b, expected, r);
        end
      end
    end

    $display("PASS");
    $finish;
  end

endmodule
