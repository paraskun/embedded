`timescale 1ns / 1ps

module tb_div;
    logic i = 0;
    logic r = 0;
    wire o;

    div #(.DIV(3)) DUT(.i(i), .r(r), .o(o));

    always #5 i = ~i;

    initial begin
        $dumpfile("sim.vcd");
        $dumpvars(0, tb_div);

        #1 r = 1;
        #1;
        if (o !== 1'b0)
            $fatal(1, "Reset did not clear the divider output");
        r = 0;

        for (int cycle = 1; cycle <= 9; cycle++) begin
            @(posedge i);
            #1;
            if (o !== (cycle % 3 == 0))
                $fatal(1, "Unexpected divider output at cycle %0d", cycle);
        end

        $finish;
    end
endmodule
