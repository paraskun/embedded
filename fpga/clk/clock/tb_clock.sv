`timescale 1ns / 1ps

module tb_clock;
    logic i = 0;
    logic r = 0;
    wire [5:0] m, s;

    clock #(.DIV(2)) DUT(.i(i), .r(r), .m(m), .s(s));

    always #5 i = ~i;

    task check_time(input logic [5:0] minutes, seconds);
        #1;
        if ({m, s} !== {minutes, seconds})
            $fatal(1, "Time %0d:%0d, expected %0d:%0d", m, s, minutes, seconds);
    endtask

    initial begin
        $dumpfile("sim.vcd");
        $dumpvars(0, tb_clock);

        #1 r = 1;
        check_time(0, 0);
        r = 0;

        repeat (3) @(posedge i);
        check_time(0, 1);
        repeat (116) @(posedge i);
        check_time(0, 59);
        repeat (2) @(posedge i);
        check_time(1, 0);
        repeat (7080) @(posedge i);
        check_time(0, 0);

        $finish;
    end
endmodule
