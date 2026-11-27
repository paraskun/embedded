`timescale 1ns / 1ps

module tb_decoder;
    logic [5:0] i;
    wire [13:0] o;
    logic [6:0] digits [0:9];

    decoder DUT(.i(i), .o(o));

    initial begin
        $dumpfile("sim.vcd");
        $dumpvars(0, tb_decoder);

        digits[0] = 7'b1111110;
        digits[1] = 7'b0110000;
        digits[2] = 7'b1101101;
        digits[3] = 7'b1111001;
        digits[4] = 7'b0110011;
        digits[5] = 7'b1011011;
        digits[6] = 7'b1011111;
        digits[7] = 7'b1110000;
        digits[8] = 7'b1111111;
        digits[9] = 7'b1111011;

        for (int value = 0; value < 64; value++) begin
            i = value[5:0];
            #1;
            if (o !== {digits[value / 10], digits[value % 10]})
                $fatal(1, "Unexpected segment pattern for %0d: %b", value, o);
        end

        $finish;
    end
endmodule
