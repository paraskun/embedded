`timescale 1ns / 1ps

module lfsr(
    input               clk,
    input               rst,
    input               run,
    input               dat,
    output logic [11:0] rem
    );

    localparam [11:0] POLY = 12'h539;

    logic        f;
    logic [11:0] r;

    assign f = rem[11] ^ dat;
    assign r = {rem[10:0], 1'b0} ^ (f ? POLY : 12'b0);

    always_ff @(posedge clk) begin
        if (rst)
            rem <= 12'b0;
        else if (run)
            rem <= r;
    end

endmodule