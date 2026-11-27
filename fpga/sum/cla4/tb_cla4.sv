`timescale 1ns / 1ps

module tb_cla4;
    logic [3:0] pin, gin;
    logic cin;
    wire [3:1] carry;
    wire cout, p, g;
    logic [4:0] expected;
    logic [4:0] expected_generate;

    cla4 DUT(.pin(pin), .gin(gin), .cin(cin), ._cin(carry),
             .cout(cout), .p(p), .g(g));

    initial begin
        $dumpfile("sim.vcd");
        $dumpvars(0, tb_cla4);

        for (int pattern = 0; pattern < 512; pattern++) begin
            {pin, gin, cin} = pattern[8:0];
            expected[0] = cin;
            expected_generate[0] = 0;
            for (int bit_index = 0; bit_index < 4; bit_index++) begin
                expected[bit_index + 1] = gin[bit_index] |
                    (pin[bit_index] & expected[bit_index]);
                expected_generate[bit_index + 1] = gin[bit_index] |
                    (pin[bit_index] & expected_generate[bit_index]);
            end
            #1;
            if ({cout, carry, p, g} !== {expected[4:1], (&pin), expected_generate[4]})
                $fatal(1, "Unexpected carry, propagate, or generate for pattern %0d", pattern);
        end

        $finish;
    end
endmodule
