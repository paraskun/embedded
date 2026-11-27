`timescale 1ns / 1ps

module tb_clocker;
    localparam logic [13:0] ZERO = {7'b1111110, 7'b1111110};
    localparam logic [13:0] ONE = {7'b1111110, 7'b0110000};
    logic i = 0;
    logic r = 0;
    wire [13:0] om, os;

    clocker #(.DIV(2)) DUT(.i(i), .r(r), .om(om), .os(os));

    always #5 i = ~i;

    initial begin
        $dumpfile("sim.vcd");
        $dumpvars(0, tb_clocker);

        #1 r = 1;
        #1;
        if ({om, os} !== {ZERO, ZERO})
            $fatal(1, "Expected display 00:00 after reset");
        r = 0;

        repeat (3) @(posedge i);
        #1;
        if ({om, os} !== {ZERO, ONE})
            $fatal(1, "Expected display 00:01");

        repeat (118) @(posedge i);
        #1;
        if ({om, os} !== {ONE, ZERO})
            $fatal(1, "Expected display 01:00");

        $finish;
    end
endmodule
